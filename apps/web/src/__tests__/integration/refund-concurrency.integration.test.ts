import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bookingLines, bookings, invoices, journalEntries, journalLines, paymentPlans } from '@/lib/schema';
import * as auth from '@/lib/api-auth';
import * as periods from '@/lib/period-lock';
import * as counters from '@/lib/invoice-counter';
import { POST as recordPayment } from '@/app/api/payments/record/route';
import { POST } from '@/app/api/refunds/process/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'refund-user', agencyId, role: 'accountant' }),
}));

const agencyId = 'refund-race-' + crypto.randomUUID();
const bookingId = agencyId + '-booking';
const originalInvoiceId = agencyId + '-invoice';
const entryId = agencyId + '-sale';

async function seed(paidHalalas = 10_000) {
  const db = getTestDb();
  await db.insert(agencies).values({ id: agencyId, nameAr: 'وكالة اختبار الاسترداد' });
  await db.insert(bookings).values({
    id: bookingId, agencyId, bookingNumber: 'B1', serviceType: 'hotel',
    totalPriceHalalas: 10_000, paidHalalas,
  });
  await db.insert(bookingLines).values({
    id: agencyId + '-line', agencyId, bookingId, serviceType: 'hotel', description: 'Room',
    totalPriceExclVatHalalas: 10_000, vatRateBps: 0, revenueModel: 'principal',
  });
  await db.insert(journalEntries).values({
    id: entryId, agencyId, entryNumber: 'JE1', date: '2026-01-01', source: 'invoice', sourceId: originalInvoiceId, isPosted: true,
    totalDebitHalalas: 10_000, totalCreditHalalas: 10_000,
  });
  await db.insert(journalLines).values([
    { id: entryId + '-dr', agencyId, entryId, accountCode: '1120', debitHalalas: 10_000 },
    { id: entryId + '-cr', agencyId, entryId, accountCode: '4100', creditHalalas: 10_000 },
  ]);
  await db.insert(invoices).values({
    id: originalInvoiceId, agencyId, bookingId, invoiceNumber: 'INV1', issueDate: '2026-01-01',
    subtotalHalalas: 10_000, totalHalalas: 10_000, paidHalalas, journalEntryId: entryId,
    status: paidHalalas === 10_000 ? 'paid' : 'partial',
  });
  await db.insert(paymentPlans).values({
    id: agencyId + '-plan', agencyId, bookingId, invoiceId: originalInvoiceId,
    totalAmountHalalas: 10_000, numInstallments: 2,
  });
}

function refund(key: string, amount: number, fee = 0, cancelled?: number, reason = 'اختبار الاسترداد') {
  return POST(new Request('http://localhost/api/refunds/process', {
    method: 'POST',
    body: JSON.stringify({
      bookingId, originalInvoiceId, reason, idempotencyKey: key,
      refundAmountHalalas: amount, cancellationFeeHalalas: fee, cancelledTotalHalalas: cancelled,
    }),
  }));
}

// Distinct reasons model independent requests that may reach the policy
// check together. Identical intents serialize earlier on the shared revision
// and must never be put behind this two-reader barrier.
// Both transactions must read the same balances before either reserves the invoice.
// Keep the real counters, journals, idempotency keys and database writes.
function synchronizeReads() {
  const next = periods.assertPeriodOpen;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  let arrivals = 0;
  vi.spyOn(periods, 'assertPeriodOpen').mockImplementation(async (...args) => {
    if (++arrivals === 2) release();
    await ready;
    return next(...args);
  });
}

async function balances() {
  const db = getTestDb();
  const [invoice] = await db.select().from(invoices).where(eq(invoices.id, originalInvoiceId));
  const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
  const [line] = await db.select().from(bookingLines).where(eq(bookingLines.bookingId, bookingId));
  const [plan] = await db.select().from(paymentPlans).where(eq(paymentPlans.bookingId, bookingId));
  const { rows: [totals] } = await sql(`
    SELECT (SELECT count(*)::int FROM invoices WHERE original_invoice_id = '${originalInvoiceId}') AS notes,
           (SELECT sum(total_halalas)::int FROM invoices WHERE original_invoice_id = '${originalInvoiceId}') AS credit,
           (SELECT sum(amount_halalas)::int FROM payments WHERE invoice_id = '${originalInvoiceId}') AS cash,
           (SELECT count(*)::int FROM journal_entries WHERE agency_id = '${agencyId}' AND id <> '${entryId}') AS entries,
           sum(debit_halalas)::int AS dr, sum(credit_halalas)::int AS cr,
           sum(credit_halalas) FILTER (WHERE account_code = '1110')::int AS bank
      FROM journal_lines WHERE agency_id = '${agencyId}' AND entry_id <> '${entryId}'`);
  return { invoice, booking, line, plan, totals };
}

describe.skipIf(SKIP_IF_NO_DB)('refund requests on PostgreSQL', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const table of ['idempotency_keys', 'payments', 'payment_plans', 'invoices',
      'journal_lines', 'journal_entries', 'booking_lines', 'bookings', 'agency_counters']) {
      await sql(`DELETE FROM ${table} WHERE agency_id = '${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id = '${agencyId}'`);
  });
  afterAll(closeTestDb);

  it('checks the original issuer after loss of the refund key row', async () => {
    await seed();
    const first = await refund('restore', 1_000);
    expect(first.status).toBe(200);
    const original = await first.json();
    await sql(`DELETE FROM idempotency_keys WHERE agency_id = '${agencyId}' AND id = '${agencyId}_processRefund_restore'`);
    vi.spyOn(auth, 'verifyAuth').mockResolvedValueOnce({
      uid: 'another-user', agencyId, role: 'accountant', permissions: null,
    });
    const other = await refund('restore', 1_000);
    expect(other.status).toBe(409);
    expect(Object.keys(await other.json())).toEqual(['error']);
    vi.stubEnv('MASARAT_LEGACY_REVIEW', 'required');
    expect(await (await refund('restore', 1_000)).json()).toEqual(original);
    expect((await balances()).totals).toMatchObject({ notes: 1, cash: -1_000, entries: 1 });
  });

  it('rejects unknown collection fields without consuming the corrected key', async () => {
    await seed(5_000);
    const pay = (extra: object) => recordPayment(new Request('http://localhost/api/payments/record', {
      method: 'POST', body: JSON.stringify({ invoiceId: originalInvoiceId, amountHalalas: 1_000,
        paymentMethod: 'bank_transfer', idempotencyKey: 'retry', ...extra }),
    }));
    expect((await pay({ clientTime: 1 })).status).toBe(400);
    expect((await pay({})).status).toBe(200);
    expect((await balances()).totals).toMatchObject({ cash: 1_000, entries: 1 });
  });

  it('allows a simultaneous payment and partial refund without a counter/invoice deadlock', async () => {
    await seed(6_000);
    // Hold the refund at its actual journal counter while the payment starts.
    const next = counters.getNextJournalNumber;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    vi.spyOn(counters, 'getNextJournalNumber').mockImplementationOnce(async (...args) => {
      const number = await next(...args);
      started();
      await new Promise(resolve => setTimeout(resolve, 150));
      return number;
    });
    const returning = refund('return', 2_000);
    await ready;
    const collecting = recordPayment(new Request('http://localhost/api/payments/record', {
      method: 'POST', body: JSON.stringify({ bookingId, invoiceId: originalInvoiceId, amountHalalas: 1_000,
        paymentMethod: 'bank_transfer', idempotencyKey: 'collect' }),
    }));
    const responses = await Promise.all([returning, collecting]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const { invoice, booking, totals } = await balances();
    expect(invoice).toMatchObject({ paidHalalas: 5_000, creditedHalalas: 2_000, status: 'partial' });
    expect(booking?.paidHalalas).toBe(5_000);
    expect(totals).toMatchObject({ cash: -1_000, entries: 2, dr: 3_000, cr: 3_000 });
  });

  it('keeps only the declared fee paid on a full cancellation', async () => {
    await seed();
    expect((await refund('a', 9_000, 1_000)).status).toBe(200);
    const { invoice, booking, totals } = await balances();
    expect(invoice).toMatchObject({ paidHalalas: 1_000, creditedHalalas: 9_000, cancelledHalalas: 10_000, status: 'refunded' });
    expect(booking).toMatchObject({ paidHalalas: 0, status: 'cancelled' });
    expect(totals).toEqual({ notes: 1, credit: 9_000, cash: -9_000, entries: 1, dr: 10_000, cr: 10_000, bank: 9_000 });
  });

  it('finishes a prior partial cancellation without exceeding the original invoice', async () => {
    await seed();
    expect((await refund('a', 3_000)).status).toBe(200);
    expect((await refund('b', 7_000)).status).toBe(200);
    const { invoice, booking } = await balances();
    expect(invoice).toMatchObject({ paidHalalas: 0, creditedHalalas: 10_000, cancelledHalalas: 10_000, status: 'refunded' });
    expect(booking).toMatchObject({ paidHalalas: 0, status: 'cancelled' });
  });

  it.each(['compatibility', 'required'])('serializes matching legacy refunds in %s mode', async mode => {
    vi.stubEnv('MASARAT_LEGACY_REVIEW', mode);
    await seed();
    const results = await Promise.all([refund('a', 2_000), refund('b', 2_000)]);
    const count = mode === 'required' ? 1 : 2;
    expect(results.map(r => r.status).sort()).toEqual(count === 1 ? [200, 409] : [200, 200]);
    const winner = results.findIndex(r => r.status === 200);
    const again = await refund(winner === 0 ? 'a' : 'b', 2_000);
    expect(await again.json()).toEqual(await results[winner]!.json());
    const { invoice, booking, totals } = await balances();
    const amount = count * 2_000;
    expect(invoice).toMatchObject({ paidHalalas: 10_000 - amount, creditedHalalas: amount, cancelledHalalas: amount });
    expect(booking?.paidHalalas).toBe(10_000 - amount);
    expect(totals).toEqual({ notes: count, credit: amount, cash: -amount, entries: count, dr: amount, cr: amount, bank: amount });
  });

  it('keeps both partial refunds and replays a completed key without posting again', async () => {
    await seed();
    synchronizeReads();
    const [first, second] = await Promise.all([refund('a', 2_000), refund('b', 2_000, 0, undefined, 'استرداد مستقل')]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const replay = await refund('a', 2_000);
    expect(await replay.json()).toEqual(await first.json());
    const { invoice, booking, totals } = await balances();
    expect(totals).toEqual({ notes: 2, credit: 4_000, cash: -4_000, entries: 2, dr: 4_000, cr: 4_000, bank: 4_000 });
    expect(booking).toMatchObject({ paidHalalas: 6_000, status: 'confirmed' });
    expect(invoice).toMatchObject({ paidHalalas: 6_000, creditedHalalas: 4_000, cancelledHalalas: 4_000, status: 'paid' });
  });

  it('cancels the booking, lines and plan when the combined refunds close the invoice', async () => {
    await seed();
    synchronizeReads();
    const responses = await Promise.all([refund('a', 4_000, 1_000), refund('b', 5_000)]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const { invoice, booking, line, plan, totals } = await balances();
    expect(invoice).toMatchObject({ paidHalalas: 1_000, creditedHalalas: 9_000, cancelledHalalas: 10_000, status: 'refunded' });
    expect(booking).toMatchObject({ paidHalalas: 0, status: 'cancelled' });
    expect([line?.status, plan?.status]).toEqual(['cancelled', 'cancelled']);
    expect(totals).toEqual({ notes: 2, credit: 9_000, cash: -9_000, entries: 2, dr: 10_000, cr: 10_000, bank: 9_000 });
  });

  it('rolls back a second write-off that would exceed unpaid receivables', async () => {
    await seed(8_000);
    synchronizeReads();
    // Each request refunds 10 SAR and voids 20 SAR of AR. Only 20 SAR is open.
    const responses = await Promise.all([refund('a', 1_000, 0, 3_000), refund('b', 1_000, 0, 3_000, 'إلغاء مستقل')]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const { invoice, booking, totals } = await balances();
    expect(invoice).toMatchObject({ paidHalalas: 7_000, creditedHalalas: 3_000, cancelledHalalas: 3_000, status: 'paid' });
    expect(booking?.paidHalalas).toBe(7_000);
    expect(totals).toEqual({ notes: 1, credit: 3_000, cash: -1_000, entries: 1, dr: 3_000, cr: 3_000, bank: 1_000 });
  });

  it('cannot refund the same paid amount twice with different keys', async () => {
    await seed(6_000);
    synchronizeReads();
    const responses = await Promise.all([refund('a', 4_000), refund('b', 4_000, 0, undefined, 'استرداد مستقل')]);
    expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
    const { invoice, booking, totals } = await balances();
    expect(invoice).toMatchObject({ paidHalalas: 2_000, creditedHalalas: 4_000, cancelledHalalas: 4_000, status: 'partial' });
    expect(booking?.paidHalalas).toBe(2_000);
    expect(totals).toEqual({ notes: 1, credit: 4_000, cash: -4_000, entries: 1, dr: 4_000, cr: 4_000, bank: 4_000 });
  });
});
