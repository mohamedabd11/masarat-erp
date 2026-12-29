import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { agencies, bankAccounts, bookings, employees, invoices, journalEntries, journalLines, payments, paymentPlans, receiptVouchers, supplierPayments } from '@/lib/schema';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { POST as pay } from '@/app/api/supplier-payments/create/route';
import { POST as reverse } from '@/app/api/supplier-payments/reverse/route';
import { GET as readPayments } from '@/app/api/payments/route';
import { GET as readInvoices } from '@/app/api/invoices/route';
import { POST as createEmployee } from '@/app/api/employees/route';
import { PATCH as editEmployee } from '@/app/api/employees/[id]/route';
import { POST as createSupplier } from '@/app/api/suppliers/route';
import { PATCH as editSupplier } from '@/app/api/suppliers/[id]/route';
import { GET as readPlan, POST as createPlan } from '@/app/api/invoices/[id]/payment-plan/route';
import { POST as payInstallment } from '@/app/api/invoices/[id]/payment-plan/installments/[installmentId]/pay/route';
import { todayIsoDate } from '@/lib/report-dates';
import { POST as createBookingPlan } from '@/app/api/bookings/[id]/payment-plan/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async original => ({
  ...await original<typeof import('@/lib/api-auth')>(),
  verifyAuth: async (request: Request) => ({ uid: 'uat23-test', agencyId: request.headers.get('X-Test-Agency') ?? agencyId, role: 'owner', permissions: null }),
}));
vi.mock('@/lib/feature-access', () => ({ requireFeature: vi.fn().mockResolvedValue(undefined) }));

const agencyId = `uat23-${crypto.randomUUID()}`;
const otherAgency = agencyId + '-other';
const bank = agencyId + '-bank';
const date = '2026-12-22';
const req = (body?: object, agency = agencyId) => new Request('http://localhost/api?limit=1', {
  method: body ? 'POST' : 'GET', headers: { 'X-Test-Agency': agency }, body: body && JSON.stringify(body),
});
const spend = (reference: unknown, key = crypto.randomUUID(), agency = agencyId) => pay(req({
  payeeName: 'Test expense', expenseCategory: 'other', amountHalalas: 1200,
  paymentMethod: 'bank_transfer', bankAccountId: agency === agencyId ? bank : otherAgency + '-bank',
  reference, idempotencyKey: key,
}, agency));

describe.skipIf(SKIP_IF_NO_DB)('UAT-23 real financial routes', () => {
  beforeAll(async () => {
    await getTestDb().insert(agencies).values([{ id: agencyId, nameAr: 'اختبار مستقل' }, { id: otherAgency, nameAr: 'اختبار عزل' }]);
    await getTestDb().insert(bankAccounts).values([agencyId, otherAgency].map(id => ({
      id: id + '-bank', agencyId: id, nameAr: 'خزينة الاختبار', type: 'bank', currentBalanceHalalas: 100000,
    })));
  });
  afterAll(async () => {
    try {
      for (const table of ['audit_log', 'idempotency_keys', 'bank_transactions', 'supplier_payments', 'payment_plan_installments', 'payment_plans', 'payments', 'receipt_vouchers', 'invoices', 'bookings', 'journal_lines', 'journal_entries', 'bank_accounts', 'employees', 'suppliers']) {
        await sql(`DELETE FROM ${table} WHERE agency_id IN ('${agencyId}', '${otherAgency}')`);
      }
      await sql(`DELETE FROM agencies WHERE id IN ('${agencyId}', '${otherAgency}')`);
    } finally { await closeTestDb(); }
  });

  it('reserves a payout reference across concurrent requests, but replays its original key', async () => {
    const key = crypto.randomUUID();
    const first = await spend('  UAT-23-REF  ', key);
    expect(first.status, JSON.stringify(await first.clone().json())).toBe(200);
    expect((await spend('  UAT-23-REF  ', key)).status).toBe(200);
    expect((await spend('uat-23-ref')).status).toBe(409);
    const race = await Promise.all([spend('RACE-23'), spend(' race-23 ')]);
    expect(race.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await spend('uat-23-ref', undefined, otherAgency)).status).toBe(200);
    const rows = await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.agencyId, agencyId));
    expect(rows).toHaveLength(2);
  });

  it('rejects reversing the reversal and preserves the exact cash and journal movement', async () => {
    const original = await spend('REV-23');
    const { supplierPaymentId } = await original.json();
    const id = supplierPaymentId ?? (await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.reference, 'REV-23')))[0]!.id;
    const before = (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id, bank)))[0]!.currentBalanceHalalas;
    const result = await reverse(req({ supplierPaymentId: id }));
    expect(result.status, JSON.stringify(await result.clone().json())).toBe(200);
    const reversal = await result.json();
    expect((await reverse(req({ supplierPaymentId: reversal.id }))).status).toBe(400);
    expect((await reverse(req({ supplierPaymentId: id }))).status).toBe(409);
    const after = (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id, bank)))[0]!.currentBalanceHalalas;
    expect(after - before).toBe(1200);
    const rows = await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.agencyId, agencyId));
    expect(rows.filter(row => row.originalPaymentId === id)).toHaveLength(1);
    const posted = await getTestDb().select().from(journalLines).where(eq(journalLines.entryId, rows.find(row => row.originalPaymentId === id)!.journalEntryId!));
    expect(posted.reduce((sum, row) => sum + row.debitHalalas, 0)).toBe(1200);
    expect(posted.reduce((sum, row) => sum + row.creditHalalas, 0)).toBe(1200);
  });

  it('reconciles invoice collections and unapplied deposits without mirrored or reversed double counts', async () => {
    const invoice = agencyId + '-invoice';
    await getTestDb().insert(invoices).values({ id: invoice, agencyId, invoiceNumber: 'INV-UAT23', totalHalalas: 20000, paidHalalas: 10000, issueDate: date, status: 'partial' });
    await getTestDb().insert(journalEntries).values({ id: agencyId + '-mirror-je', agencyId, entryNumber: 'JE-UAT23', date, source: 'payment', isPosted: true });
    await getTestDb().insert(payments).values({ id: agencyId + '-payment', agencyId, invoiceId: invoice, amountHalalas: 10000, method: 'cash', date, voucherNumber: 'RCT-MIRROR', journalEntryId: agencyId + '-mirror-je' });
    await getTestDb().insert(receiptVouchers).values([
      { id: agencyId + '-mirror', invoiceId: invoice, amountHalalas: 10000, voucherNumber: 'RCT-MIRROR', journalEntryId: agencyId + '-mirror-je' },
      { id: agencyId + '-receipt', invoiceId: invoice, amountHalalas: 3000, voucherNumber: 'RCT-ORIG' },
      { id: agencyId + '-reversal', amountHalalas: 3000, voucherNumber: 'RCT-REVERSE', originalVoucherId: agencyId + '-receipt', isRefund: 'true' },
      { id: agencyId + '-deposit', amountHalalas: 11722, voucherNumber: 'RCT-DEPOSIT' },
    ].map(row => ({ agencyId, method: 'cash', date, ...row })));
    const p = await readPayments(req());
    const i = await readInvoices(req());
    expect(p.status).toBe(200); expect(i.status).toBe(200);
    const ps = (await p.json()).summary, inv = (await i.json()).summary;
    expect(ps).toMatchObject({ netCollected: 21722, invoiceCollected: 10000, unallocatedCollected: 11722 });
    expect(inv.totalCollected).toBe(10000);
    expect(ps.netCollected - inv.totalCollected).toBe(ps.unallocatedCollected);
  });

  it('prevents concurrent duplicate employee identities across both fields and allows the same name or another agency', async () => {
    const body = { nameAr: 'موظف اختبار', nationalityType: 'expat' };
    const race = await Promise.all([
      createEmployee(req({ ...body, employeeNumber: 'E-IDENTITY-A', nationalId: '١٢٣٤٥٦٧٨٩٠' })),
      createEmployee(req({ ...body, employeeNumber: 'E-IDENTITY-B', iqamaNumber: '1234567890' })),
    ]);
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    expect((await createEmployee(req({ ...body, iqamaNumber: '1234567890' }, otherAgency))).status).toBe(200);
    const extra = await createEmployee(req({ ...body, iqamaNumber: '2222222222' }));
    expect(extra.status).toBe(200);
    const { id } = await extra.json();
    expect((await editEmployee(req({ iqamaNumber: '1234567890' }), { params: { id } })).status).toBe(409);
    expect((await getTestDb().select().from(employees).where(eq(employees.id, id)))[0]!.iqamaNumber).toBe('2222222222');
  });

  it('validates supplier fields on create and edit without changing the saved record on rejection', async () => {
    expect((await createSupplier(req({ nameAr: '   ', phone: 'abc' }))).status).toBe(400);
    const response = await createSupplier(req({ nameAr: 'مورد صحيح', phone: '+966 50 123 4567', vatNumber: '300000000000003' }));
    expect(response.status).toBe(200);
    const { id } = await response.json();
    expect((await editSupplier(req({ email: 'bad', isActive: 'yes' }), { params: { id } })).status).toBe(400);
    expect((await editSupplier(req({ notes: 'ملاحظة\nسطر ثان' }), { params: { id } })).status).toBe(200);
    expect((await editSupplier(req({ notes: 'test' }, otherAgency), { params: { id } })).status).toBe(404);
  });

  it('schedules the remaining 184 of a direct invoice after a prior 92 payment and collects each installment once', async () => {
    const invoiceId = agencyId + '-direct-plan';
    await getTestDb().insert(invoices).values({ id: invoiceId, agencyId, invoiceNumber: 'INV-PLAN-276', issueDate: todayIsoDate(), totalHalalas: 27600, paidHalalas: 9200, status: 'partial' });
    const context = { params: { id: invoiceId } };
    expect((await readPlan(req(), context)).status).toBe(200);
    const body = { numInstallments: 2, firstDueDate: todayIsoDate() };
    const results = await Promise.all([createPlan(req(body), context), createPlan(req(body), context)]);
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    const schedule = await (await readPlan(req(), context)).json();
    expect(schedule.plan).toMatchObject({ invoiceId, bookingId: null, totalAmountHalalas: 18400, remainingHalalas: 18400 });
    expect(schedule.installments.map((row: any) => row.amountHalalas)).toEqual([9200, 9200]);
    const post = (installmentId: string, agency = agencyId) => payInstallment(req({ paymentMethod: 'bank_transfer', bankAccountId: bank }, agency), { params: { id: invoiceId, installmentId } });
    expect((await post(schedule.installments[0].id, otherAgency)).status).toBe(404);
    const first = await post(schedule.installments[0].id);
    expect(first.status, JSON.stringify(await first.clone().json())).toBe(200);
    expect((await post(schedule.installments[0].id)).status).toBe(200);
    const partial = await (await readPlan(req(), context)).json();
    expect(partial.plan.remainingHalalas).toBe(9200);
    expect(partial.installments.map((row: any) => row.status)).toEqual(['paid', 'pending']);
    expect((await post(schedule.installments[1].id)).status).toBe(200);
    const completed = await (await readPlan(req(), context)).json();
    expect(completed.plan).toMatchObject({ status: 'completed', remainingHalalas: 0 });
    expect(completed.installments.every((row: any) => row.status === 'paid')).toBe(true);
    const saved = (await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId)))[0]!;
    expect(saved).toMatchObject({ paidHalalas: 27600, status: 'paid', bookingId: null });
    const paid = await getTestDb().select().from(payments).where(eq(payments.invoiceId, invoiceId));
    expect(paid).toHaveLength(2);
    expect(paid.reduce((total, row) => total + row.amountHalalas, 0)).toBe(18400);
  });

  it('serializes competing plan creation from the booking and invoice entry points', async () => {
    const bookingId = agencyId + '-plan-booking', invoiceId = agencyId + '-booked-plan-invoice';
    await getTestDb().insert(bookings).values({ id: bookingId, agencyId, bookingNumber: 'BK-PLAN-RACE', serviceType: 'hotel', status: 'confirmed' });
    await getTestDb().insert(invoices).values({ id: invoiceId, agencyId, bookingId, invoiceNumber: 'INV-PLAN-RACE', issueDate: todayIsoDate(), totalHalalas: 20000, status: 'issued' });
    const body = { numInstallments: 2, firstDueDate: todayIsoDate() };
    const results = await Promise.all([
      createPlan(req(body), { params: { id: invoiceId } }),
      createBookingPlan(req(body), { params: { id: bookingId } }),
    ]);
    // Either endpoint can win: invoice creation returns 200, booking creation 201.
    expect([200, 409]).toContain(results[0]!.status);
    expect([201, 409]).toContain(results[1]!.status);
    expect(results.filter(response => response.status === 409)).toHaveLength(1);
    expect(await getTestDb().select().from(paymentPlans).where(eq(paymentPlans.invoiceId, invoiceId))).toHaveLength(1);
  });
});
