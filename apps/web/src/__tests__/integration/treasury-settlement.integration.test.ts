import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bankAccounts, bankTransactions, bookings, bookingLines, exchangeRates, invoices, journalEntries, journalLines, paymentPlans, paymentPlanInstallments } from '@/lib/schema';
import { POST as refund } from '@/app/api/refunds/process/route';
import { POST as installment } from '@/app/api/bookings/[id]/payment-plan/installments/[installmentId]/pay/route';
import { POST as revalue } from '@/app/api/accounting/fx-revaluation/route';
import { GET as flow } from '@/app/api/reports/cash-flow/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'test', agencyId, role: 'owner' }),
}));

let agencyId: string, bank: string, cash: string;
const today = new Date().toISOString().slice(0, 10);
const req = (body: object) => new Request('http://localhost/api', {
  method: 'POST', body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...body }),
});
const read = () => new Request('http://localhost/api?from='+today+'&to='+today+'&asOf='+today);
async function ok(response: Promise<Response>) {
  const res = await response, data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(200);
  return data;
}
const account = (id:string, type='bank', props={}) => getTestDb().insert(bankAccounts)
  .values({id, agencyId, type, nameAr:id, ...props});
const balance = async (id=bank) => (await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id,id)))[0]!.currentBalanceHalalas;
const moves = () => getTestDb().select().from(bankTransactions).where(eq(bankTransactions.agencyId,agencyId));
const gl = async (code:string) => (await sql(`SELECT coalesce(sum(debit_halalas-credit_halalas),0)::int AS n
  FROM journal_lines WHERE agency_id='${agencyId}' AND account_code='${code}'`)).rows[0].n;
async function sale(paidHalalas: number) {
  const bookingId = agencyId + '-booking', originalInvoiceId = agencyId + '-invoice', entryId = agencyId + '-sale';
  const db = getTestDb();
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
    status: paidHalalas === 10_000 ? 'paid' : 'issued',
  });
  await db.insert(paymentPlans).values({
    id: agencyId + '-plan', agencyId, bookingId, invoiceId: originalInvoiceId,
    totalAmountHalalas: 10_000, numInstallments: 1,
  });
  return {bookingId, originalInvoiceId};
}

describe.skipIf(SKIP_IF_NO_DB)('settlements and FX presentation',()=>{
  beforeEach(async()=>{
    agencyId='tr-'+crypto.randomUUID(); bank=agencyId+'b'; cash=agencyId+'c';
    await getTestDb().insert(agencies).values({id:agencyId,nameAr:'اختبار'});
    await account(bank); await account(cash,'cash');
  });
  afterEach(async()=>{
    vi.restoreAllMocks();
    for(const table of ['payment_plan_installments','payment_plans','bank_transactions','bank_accounts','exchange_rates',
      'idempotency_keys','audit_log','supplier_payments','payments','receipt_vouchers','invoices',
      'journal_lines','journal_entries','booking_lines','bookings','agency_counters']) await sql(`DELETE FROM ${table} WHERE agency_id='${agencyId}'`);
    await sql(`DELETE FROM agencies WHERE id='${agencyId}'`);
  });
  afterAll(closeTestDb);


  it('moves a paid installment to the selected bank only once', async () => {
    const {bookingId, originalInvoiceId: invoiceId} = await sale(0);
    const installmentId = agencyId + '-inst';
    await getTestDb().insert(paymentPlanInstallments).values({
      id: installmentId, agencyId, planId: agencyId + '-plan', bookingId, invoiceId, installmentNumber: 1,
      dueDate: today, amountHalalas: 10_000,
    });
    const post = () => installment(req({paymentMethod:'bank_transfer', bankAccountId:bank}),
      {params:{id:bookingId, installmentId}});
    await ok(post());
    await ok(post());
    expect(await gl('1110')).toBe(10000);
    expect(await balance()).toBe(10000);
    expect(await moves()).toHaveLength(1);
  });
  it('moves the refunded amount without the retained cancellation fee', async () => {
    const ids = await sale(10000);
    await getTestDb().update(bankAccounts).set({currentBalanceHalalas:10000}).where(eq(bankAccounts.id,bank));
    const body = {...ids, bankAccountId:bank, idempotencyKey:crypto.randomUUID(), reason:'إلغاء',
      refundAmountHalalas:9000, cancellationFeeHalalas:1000};
    await ok(refund(req(body)));
    await ok(refund(req(body)));
    expect(await gl('1110')).toBe(-9000);
    expect(await balance()).toBe(1000);
    expect(await moves()).toHaveLength(1);
  });
  for (const delta of [2500,-2500]) it('separates FX from operating cash ' + delta, async () => {
    await account(agencyId+'fx','bank',{currency:'USD', fxBalanceMinor:10000,currentBalanceHalalas:37500});
    await getTestDb().insert(exchangeRates).values({
      id:agencyId+'rate',agencyId,fromCurrency:'USD',toCurrency:'SAR',rate:37500+delta,effectiveDate:today,
    });
    await ok(revalue(req({revaluationDate:today,acknowledgeRateDates:true})));
    expect(await balance(agencyId+'fx')).toBe(37500+delta);
    expect(await moves()).toHaveLength(0);
    const report = await ok(flow(read()));
    expect(report).toMatchObject({operating:{netIncome:delta,total:0},netCashChange:0,
      exchangeRateEffect:delta, cashAndBankChange:delta, difference:0, isReconciled:true});
  });
});
