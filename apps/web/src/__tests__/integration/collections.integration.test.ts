import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bookings, customers, invoices, paymentPlans, paymentPlanInstallments, receiptVouchers } from '@/lib/schema';
import { GET as paymentDetail } from '@/app/api/payments/[id]/route';
import { POST as record } from '@/app/api/payments/record/route';
import { POST as create } from '@/app/api/receipts/create/route';
import { POST as apply } from '@/app/api/receipts/[id]/apply/route';
import { POST as advance } from '@/app/api/invoices/[id]/apply-advance/route';
import { POST as reverse } from '@/app/api/receipts/[id]/reverse/route';
import { PATCH as cancel } from '@/app/api/invoices/[id]/route';
import { POST as payInstallment } from '@/app/api/bookings/[id]/payment-plan/installments/[installmentId]/pay/route';
import { POST as createPlan, DELETE as cancelPlan } from '@/app/api/bookings/[id]/payment-plan/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async (load) => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'collector', agencyId, role: 'owner' }),
}));

let agencyId: string, bookingId: string, invoiceId: string;
const ctx = (id: string) => ({ params: { id } });
const request = (body: object) => new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) });
const pay = (amountHalalas: number, idempotencyKey?: string) =>
  record(request({ amountHalalas, idempotencyKey, invoiceId, paymentMethod: 'cash' }));
const receipt = (amountHalalas: number, idempotencyKey?: string, linked = true) =>
  create(request({ customerNameAr: 'عميل', paymentMethod: 'cash', amountHalalas, idempotencyKey, invoiceId: linked ? invoiceId : null }));
const viaReceipt = (id: string) => apply(request({ invoiceId }), ctx(id));
const viaInvoice = (voucherId: string) => advance(request({ voucherId }), ctx(invoiceId));
const undo = (id: string) => reverse(request({ reason: 'تصحيح' }), ctx(id));
const installment = (method = 'cash') => payInstallment(request({ paymentMethod: method }),
  { params: { id: bookingId, installmentId: agencyId + '-inst' } });

async function deposit() {
  const res = await receipt(3_000, 'deposit', false);
  expect(res.status).toBe(200);
  return (await res.json()).id as string;
}

async function plan() {
  const db = getTestDb();
  const planId = agencyId + '-plan';
  await db.insert(paymentPlans).values({ id: planId, agencyId, bookingId, invoiceId, totalAmountHalalas: 10_000, numInstallments: 1 });
  await db.insert(paymentPlanInstallments).values({
    id: agencyId + '-inst', agencyId, planId, bookingId, invoiceId, installmentNumber: 1,
    dueDate: '2026-01-01', amountHalalas: 10_000,
  });
}

// Signed activity since the opening invoice. No mocked balance or counter writes.
async function balances() {
  const { rows: [row] } = await sql(`
    SELECT (SELECT paid_halalas::int FROM invoices WHERE id = '${invoiceId}') AS paid,
           (SELECT status FROM invoices WHERE id = '${invoiceId}') AS status,
           (SELECT paid_halalas::int FROM bookings WHERE id = '${bookingId}') AS booking,
           (SELECT count(*)::int FROM payments WHERE agency_id = '${agencyId}') AS payments,
           (SELECT count(*)::int FROM receipt_vouchers WHERE agency_id = '${agencyId}') AS vouchers,
           (SELECT count(*)::int FROM journal_entries WHERE agency_id = '${agencyId}') AS entries,
           (SELECT count(*)::int FROM audit_log WHERE agency_id = '${agencyId}' AND action = 'create') AS audits,
           coalesce(sum(debit_halalas - credit_halalas), 0)::int AS difference,
           coalesce(sum(debit_halalas - credit_halalas) FILTER (WHERE account_code = '1100'), 0)::int AS cash,
           coalesce(sum(credit_halalas - debit_halalas) FILTER (WHERE account_code = '1120'), 0)::int AS collected,
           coalesce(sum(credit_halalas - debit_halalas) FILTER (WHERE account_code = '2300'), 0)::int AS deposits
    FROM journal_lines WHERE agency_id = '${agencyId}'`);
  expect(row.difference).toBe(0);
  expect(row.booking).toBe(row.paid);
  expect(row.collected).toBe(row.paid);
  expect(row.cash).toBe(row.collected + row.deposits);
  return row;
}

describe.skipIf(SKIP_IF_NO_DB)('collection handlers on PostgreSQL', () => {
  beforeEach(async () => {
    agencyId = 'collection-' + crypto.randomUUID();
    bookingId = agencyId + '-booking';
    invoiceId = agencyId + '-invoice';
    const db = getTestDb();
    await db.insert(agencies).values({ id: agencyId, nameAr: 'وكالة اختبار' });
    await db.insert(bookings).values({ id: bookingId, agencyId, bookingNumber: 'B1', serviceType: 'hotel', totalPriceHalalas: 10_000 });
    await db.insert(invoices).values({ id: invoiceId, agencyId, bookingId, invoiceNumber: 'INV1',
      issueDate: '2026-01-01', subtotalHalalas: 10_000, totalHalalas: 10_000, type: '388' });
  });
  afterEach(async () => {
    for (const table of ['idempotency_keys', 'audit_log', 'payment_plan_installments', 'payment_plans',
      'payments', 'receipt_vouchers', 'invoices', 'journal_lines', 'journal_entries', 'bookings', 'customers', 'agency_counters']) {
      await sql(`DELETE FROM ${table} WHERE agency_id = '${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id = '${agencyId}'`);
  });
  afterAll(closeTestDb);

  for (const [name, collect] of [['payment', pay], ['receipt', receipt]] as const) {
    it(name + ' requires a stable key and safe integer halalas', async () => {
      for (const key of [undefined, ' ']) expect((await collect(100, key)).status).toBe(400);
      expect((await collect(Number.MAX_SAFE_INTEGER + 1, 'x')).status).toBe(400);
      expect((await balances()).entries).toBe(0);
    });

    it(name + ' replays the same result for concurrent retries with one posting', async () => {
      const [a, b] = await Promise.all([collect(3_000, 'key'), collect(3_000, 'key')]);
      expect([a.status, b.status]).toEqual([200, 200]);
      const first = await a.json();
      expect(await b.json()).toEqual(first);
      expect(await (await collect(3_000, 'key')).json()).toEqual(first);
      expect(await balances()).toMatchObject({ entries: 1, paid: 3_000, status: 'partial',
        ...(name === 'receipt' ? { vouchers: 1, audits: 1 } : { payments: 1 }) });
    });

    it(name + ' rejects a changed amount with the same operation key', async () => {
      expect((await collect(1_000, 'key')).status).toBe(200);
      expect((await collect(2_000, 'key')).status).toBe(409);
      expect(await balances()).toMatchObject({ paid: 1_000, entries: 1 });
    });

    it(name + ' cannot collect a credit note', async () => {
      await getTestDb().update(invoices).set({ type: '381' }).where(eq(invoices.id, invoiceId));
      expect((await collect(1_000, 'note')).status).toBe(422);
      expect((await balances()).entries).toBe(0);
    });

    it(name + ' rejects a cancelled booking even when the invoice remains issued', async () => {
      await getTestDb().update(bookings).set({ status: 'cancelled' }).where(eq(bookings.id, bookingId));
      expect((await collect(1_000, 'cancelled')).status).toBe(422);
      expect((await balances()).entries).toBe(0);
    });

    it(name + ' and cancellation cannot both win', async () => {
      const [posted, cancelled] = await Promise.all([collect(2_000, 'race'), cancel(request({ action: 'cancel' }), ctx(invoiceId))]);
      expect([[200, 409], [422, 200]]).toContainEqual([posted.status, cancelled.status]);
      expect(await balances()).toMatchObject(posted.ok
        ? { paid: 2_000, status: 'partial', entries: 1 } : { paid: 0, status: 'cancelled', entries: 0 });
    });
  }

  it('prevents overcollection across payment and receipt routes, then accepts the exact remainder', async () => {
    const results = await Promise.all([pay(6_000, 'p'), receipt(6_000, 'r')]);
    expect(results.map(r => r.status).sort()).toEqual([200, 400]);
    expect(await balances()).toMatchObject({ paid: 6_000, entries: 1 });
    expect((await pay(4_000, 'rest')).status).toBe(200);
    expect(await balances()).toMatchObject({ paid: 10_000, entries: 2, status: 'paid' });
  });

  it('returns settled when credit plus cash closes the invoice', async () => {
    await getTestDb().update(invoices).set({ creditedHalalas: 4_000, status: 'partial' }).where(eq(invoices.id, invoiceId));
    const res = await pay(6_000, 'settle');
    expect(await res.json()).toMatchObject({ invoiceStatus: 'settled', remainingDueHalalas: 0 });
    expect(await balances()).toMatchObject({ paid: 6_000, status: 'paid' });
  });

  it('reverses a partial linked receipt exactly once', async () => {
    const { id } = await (await receipt(3_000, 'first')).json();
    const results = await Promise.all([undo(id), undo(id)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await balances()).toMatchObject({ paid: 0, status: 'issued', entries: 2, vouchers: 2, cash: 0 });
  });

  for (const [label, applyDeposit] of [['receipt', viaReceipt], ['invoice', viaInvoice]] as const) {
    it(label + ' cannot spend a reversed deposit', async () => {
      const id = await deposit();
      expect((await undo(id)).status).toBe(200);
      expect((await applyDeposit(id)).status).toBe(409);
      expect(await balances()).toMatchObject({ paid: 0, deposits: 0, entries: 2 });
    });

    it(label + ' cannot use a deposit for a different named customer', async () => {
      const id = await deposit();
      const db = getTestDb();
      await db.insert(customers).values(['A', 'B'].map(nameAr => ({ id: agencyId + nameAr, agencyId, nameAr })));
      await db.update(invoices).set({ customerId: agencyId + 'A' }).where(eq(invoices.id, invoiceId));
      await db.update(receiptVouchers).set({ customerId: agencyId + 'B' }).where(eq(receiptVouchers.id, id));
      expect((await applyDeposit(id)).status).toBe(400);
      expect(await balances()).toMatchObject({ paid: 0, deposits: 3_000, entries: 1 });
    });

    it(label + ' cannot apply a deposit to a credit note', async () => {
      const id = await deposit();
      await getTestDb().update(invoices).set({ type: '381' }).where(eq(invoices.id, invoiceId));
      expect((await applyDeposit(id)).status).toBe(422);
      expect(await balances()).toMatchObject({ paid: 0, deposits: 3_000 });
    });

    it(label + ' application racing reversal leaves no cash, deposit or collection', async () => {
      const id = await deposit();
      const [applied, reversed] = await Promise.all([applyDeposit(id), undo(id)]);
      expect(reversed.status).toBe(200);
      expect([200, 409]).toContain(applied.status);
      expect(await balances()).toMatchObject({ paid: 0, cash: 0, deposits: 0, entries: applied.ok ? 3 : 2 });
    });
  }

  for (const [label, other] of [['same', viaReceipt], ['alternate', viaInvoice]] as const) {
    it('applies one voucher only once via the ' + label + ' route', async () => {
      const id = await deposit();
      const responses = await Promise.all([viaReceipt(id), other(id)]);
      expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
      expect(await balances()).toMatchObject({ paid: 3_000, deposits: 0, entries: 2, status: 'partial' });
    });
  }

  it('loads standalone voucher numbers for printing and distinguishes the reversal', async () => {
    const original = await (await receipt(3_000, 'standalone', false)).json();
    const detail = (id: string) => paymentDetail(new Request('http://localhost/api/payments/' + id), ctx(id));
    expect(await (await detail(original.id)).json()).toMatchObject({
      payment: { voucherNumber: original.voucherNumber, amountHalalas: 3_000, isRefund: 'false' },
    });
    const reversal = await (await undo(original.id)).json();
    expect(await (await detail(reversal.reversalId)).json()).toMatchObject({
      payment: { voucherNumber: reversal.voucherNumber, originalVoucherId: original.id, isRefund: 'true' },
    });
    expect(await (await detail(original.id)).json()).toMatchObject({ payment: { reversed: true } });
  });

  it('reverses legacy partial receipts stored with issued status', async () => {
    const { id } = await (await receipt(2_000, 'legacy')).json();
    await getTestDb().update(invoices).set({ status: 'issued' }).where(eq(invoices.id, invoiceId));
    expect((await undo(id)).status).toBe(200);
    expect(await balances()).toMatchObject({ paid: 0, entries: 2, status: 'issued' });
  });

  it('keeps a payable debit note collectible and retries a rejected amount without residue', async () => {
    await getTestDb().update(invoices).set({ type: '383' }).where(eq(invoices.id, invoiceId));
    expect((await pay(10_001, 'retry')).status).toBe(400);
    expect((await pay(10_000, 'retry')).status).toBe(200);
    expect(await balances()).toMatchObject({ paid: 10_000, payments: 1, entries: 1 });
  });

  it('does not issue a schedule with zero-value installments', async () => {
    await getTestDb().update(invoices).set({ creditedHalalas: 9_999 }).where(eq(invoices.id, invoiceId));
    const res = await createPlan(request({ numInstallments: 2, firstDueDate: '2099-01-01' }), ctx(bookingId));
    expect(res.status).toBe(400);
  });

  it('replays an installment once and rejects a changed method', async () => {
    await plan();
    const [a, b] = await Promise.all([installment(), installment()]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await a.json()).toEqual(await b.json());
    expect((await installment('card')).status).toBe(409);
    expect(await balances()).toMatchObject({ paid: 10_000, payments: 1, entries: 1 });
  });

  it('prevents duplicate active installment schedules for a booking', async () => {
    const start = () => createPlan(request({ numInstallments: 2, firstDueDate: '2099-01-01' }), ctx(bookingId));
    const results = await Promise.all([start(), start()]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await getTestDb().select().from(paymentPlans).where(eq(paymentPlans.bookingId, bookingId))).toHaveLength(1);
  });

  it('serializes payment of the last installment with cancellation of the plan', async () => {
    await plan();
    const [payment, cancelled] = await Promise.all([installment(), cancelPlan(request({}), ctx(bookingId))]);
    expect([[200, 404], [200, 409], [422, 200]]).toContainEqual([payment.status, cancelled.status]);
    const [current] = await getTestDb().select().from(paymentPlans).where(eq(paymentPlans.bookingId, bookingId));
    expect(current?.status).toBe(payment.ok ? 'completed' : 'cancelled');
    expect((await balances()).paid).toBe(payment.ok ? 10_000 : 0);
  });
});
