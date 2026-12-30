import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, customers, suppliers, supplierPayments, bankAccounts, bankTransactions, cheques, exchangeRates, invoices,
  journalEntries, journalLines, accountingPeriods, chartOfAccounts, payments, receiptVouchers, bookings, bookingLines } from '@/lib/schema';
import * as counters from '@/lib/invoice-counter';
import { POST as transact } from '@/app/api/banking/transactions/route';
import { GET as banking } from '@/app/api/banking/route';
import { GET as inspectAlignment, POST as settleBalance } from '@/app/api/banking/ledger-alignment/route';
import { GET as listReceipts } from '@/app/api/receipts/route';
import { GET as supplierAttribution, POST as assignSupplier } from '@/app/api/invoices/[id]/supplier/route';
import { POST as cashflow } from '@/app/api/receipts/create/route';
import { POST as undoReceipt } from '@/app/api/receipts/[id]/reverse/route';
import { POST as pay } from '@/app/api/supplier-payments/create/route';
import { POST as undoPay } from '@/app/api/supplier-payments/reverse/route';
import { POST as reclassify } from '@/app/api/supplier-payments/[id]/reclassify-expense/route';
import { POST as manualJournal } from '@/app/api/accounting/journal/route';
import { POST as reverseManualJournal } from '@/app/api/accounting/journal/[id]/reverse/route';
import { GET as chequeTargets } from '@/app/api/cheques/route';
import { POST as collect } from '@/app/api/payments/record/route';
import { POST as issue } from '@/app/api/cheques/route';
import { PATCH as change } from '@/app/api/cheques/[id]/route';
import { POST as revalue } from '@/app/api/accounting/fx-revaluation/route';
import { GET as listRates, POST as addRate } from '@/app/api/banking/rates/route';
import { PATCH as editRate } from '@/app/api/banking/rates/[id]/route';
import { GET as trial } from '@/app/api/accounting/trial-balance/route';
import { GET as profit } from '@/app/api/reports/pl/route';
import { GET as flow } from '@/app/api/reports/cash-flow/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
import { POST as createBooking } from '@/app/api/bookings/create/route';
import { GET as readBooking } from '@/app/api/bookings/[id]/route';
import { PATCH as linkBookingLine } from '@/app/api/bookings/[id]/lines/[lineId]/route';
import { POST as invoiceBooking } from '@/app/api/invoices/create/route';
import { GET as supplierStatement } from '@/app/api/suppliers/[id]/statement/route';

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
const journals = () => getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId,agencyId));
const gl = async (code:string) => (await sql(`SELECT coalesce(sum(debit_halalas-credit_halalas),0)::int AS n
  FROM journal_lines WHERE agency_id='${agencyId}' AND account_code='${code}'`)).rows[0].n;
const receipt = (extra={}) => cashflow(req({customerNameAr:'عميل',amountHalalas:10000,paymentMethod:'bank_transfer',...extra}));
const spend = (extra={}) => pay(req({payeeName:'مورد',expenseCategory:'other',paymentMethod:'bank_transfer',amountHalalas:3000,...extra}));
const transfer = (extra={}) => transact(req({type:'transfer',bankAccountId:bank,toBankAccountId:cash,date:today,amountHalalas:4000,...extra}));
const deposit = () => ok(transact(req({bankAccountId:bank,type:'deposit',date:today,amountHalalas:10000,counterAccountCode:'3100'})));
const cheque = (extra:{type?:string;issueDate?:string;status?:string}={}) => issue(req({
  ...(extra.type==='outgoing'?{supplierId:agencyId}:{invoiceId:agencyId+'i',customerId:agencyId}),type:'incoming',chequeNumber:'CH01',bankAccountId:bank,amountHalalas:3500,issueDate:today,...extra}));
const update = (id:string,status:string,extra={}) => change(req({status,...extra}),{params:{id}});
async function fx(twoRates=true) {
  for(const [currency,rate] of [['USD',40000],['EUR',35000]] as const) {
    await account(agencyId+currency,'bank',{currency,fxBalanceMinor:10000,currentBalanceHalalas:37500});
    if(twoRates || currency==='USD') await getTestDb().insert(exchangeRates).values({
      id:agencyId+currency,agencyId,fromCurrency:currency,toCurrency:'SAR',rate,effectiveDate:today,
    });
  }
}
const runFx = (dryRun=false) => revalue(req({revaluationDate:today,dryRun,acknowledgeRateDates:true}));

describe.skipIf(SKIP_IF_NO_DB)('treasury route and ledger integrity',()=>{
  it('round trips currency names and distinct rates and keeps revaluation on the reference rate', async () => {
    const { id } = await ok(addRate(req({
      fromCurrency: 'XTS', rate: 2, buyRate: 1.9, sellRate: 2.1,
      nameAr: 'عملة الاختبار', nameEn: 'Test currency', effectiveDate: today,
    })));
    expect((await ok(listRates(read()))).rates).toEqual([expect.objectContaining({
      id, rate: 2, buyRate: 1.9, sellRate: 2.1, nameAr: 'عملة الاختبار', nameEn: 'Test currency',
    })]);
    await ok(editRate(req({ rate: 2.25, buyRate: 2.2, sellRate: 2.3 }), { params: { id } }));
    await account(agencyId + '-x', 'bank', { currency: 'XTS', fxBalanceMinor: 10000, currentBalanceHalalas: 20000 });
    await ok(runFx());
    expect(await balance(agencyId + '-x')).toBe(22500);
  });

  beforeEach(async()=>{
    agencyId='tr-'+crypto.randomUUID(); bank=agencyId+'b'; cash=agencyId+'c';
    await getTestDb().insert(agencies).values({id:agencyId,nameAr:'اختبار'});
    await account(bank); await account(cash,'cash');
    await getTestDb().insert(customers).values({agencyId,id:agencyId,nameAr:'عميل'});
    await getTestDb().insert(suppliers).values({agencyId,id:agencyId,nameAr:'مورد',balanceHalalas:10000});
    await getTestDb().insert(invoices).values({agencyId,id:agencyId+'i',customerId:agencyId,invoiceNumber:'CQ',
      issueDate:'2023-01-01',type:'388',totalHalalas:10000,subtotalHalalas:10000});
  });
  afterEach(async()=>{
    vi.restoreAllMocks();
    for(const table of ['cheques','bank_transactions','bank_accounts','exchange_rates','accounting_periods',
      'idempotency_keys','audit_log','supplier_payments','payments','receipt_vouchers','invoices','bookings','customers','suppliers',
      'journal_lines','journal_entries','agency_counters']) await sql(`DELETE FROM ${table} WHERE agency_id='${agencyId}'`);
    await sql(`DELETE FROM agencies WHERE id='${agencyId}'`);
  });
  afterAll(closeTestDb);

  it('counts a refund mirrored in the receipt and payment tables once across pages', async () => {
    const payment = { agencyId, amountHalalas: 10300, method: 'cash', date: today };
    const refund = { ...payment, voucherNumber: 'RCT-002', journalEntryId: agencyId + '-refund' };
    await getTestDb().insert(journalEntries).values({
      id: refund.journalEntryId, agencyId, date: today, entryNumber: 'JE1',
      totalDebitHalalas: 0, totalCreditHalalas: 0, isPosted: false,
    });
    await getTestDb().insert(payments).values([
      { ...payment, date: '2025-12-01', id: agencyId + '-collection', voucherNumber: 'RCT-001' },
      { ...refund, id: agencyId + '-payment', amountHalalas: -refund.amountHalalas },
    ]);
    await getTestDb().insert(receiptVouchers).values({
      ...refund, id: agencyId + '-receipt', isRefund: 'true',
    });
    const listing = (query: string) => ok(listReceipts(new Request('http://localhost/api/receipts?view=register&' + query)));
    const first = await listing('limit=1');
    expect(first.pagination).toMatchObject({ total: 2, totalPages: 2 });
    expect(first.summary).toEqual({ collected: 10300, refunded: 10300, standalone: 0 });
    expect(first.vouchers).toEqual([expect.objectContaining({
      id: agencyId + '-receipt', kind: 'receipt', amountHalalas: 10300, isRefund: true,
    })]);
    const second = await listing('page=2&limit=1');
    expect(second.summary).toEqual(first.summary);
    expect(second.vouchers[0].voucherNumber).toBe('RCT-001');
    expect((await listing('q=RCT-002')).summary).toMatchObject({ collected: 0, refunded: 10300 });
  });

  it('attributes a booked payable once using the existing invoice journal', async () => {
    const bookingId = agencyId + '-booking';
    const invoiceId = agencyId + 'i';
    const entryId = agencyId + '-invoice-journal';
    await getTestDb().insert(bookings).values({ id: bookingId, agencyId, bookingNumber: 'BK01', serviceType: 'hotel' });
    await getTestDb().insert(bookingLines).values({
      id: bookingId + '-line', agencyId, bookingId, description: 'فندق',
      serviceType: 'hotel', totalCostHalalas: 8000, supplierName: 'مورد',
    });
    await getTestDb().insert(journalEntries).values({
      id: entryId, agencyId, date: today, entryNumber: 'JE1', source: 'invoice', sourceId: invoiceId,
      totalDebitHalalas: 8000, totalCreditHalalas: 8000, isPosted: true,
    });
    await getTestDb().insert(journalLines).values([
      { id: entryId + '-d', agencyId, entryId, accountCode: '1200', accountNameAr: 'عملاء', debitHalalas: 8000, creditHalalas: 0 },
      { id: entryId + '-c', agencyId, entryId, accountCode: '2000', accountNameAr: 'موردون', debitHalalas: 0, creditHalalas: 8000 },
    ]);
    await getTestDb().update(invoices).set({ bookingId, journalEntryId: entryId }).where(eq(invoices.id, invoiceId));
    const params = { id: invoiceId };
    const before = await ok(supplierAttribution(read(), { params }));
    expect(before.supplier.candidate).toMatchObject({ id: agencyId, amount: 8000 });
    const submit = () => assignSupplier(req({ supplierId: agencyId, expectedAmount: 8000 }), { params });
    const results = await Promise.all([submit(), submit()]);
    expect(results.map(response => response.status).sort()).toEqual([200, 409]);
    const after = await ok(supplierAttribution(read(), { params }));
    expect(after.supplier).toMatchObject({ linked: [{ id: agencyId }], candidate: null });
    const [supplier] = await getTestDb().select().from(suppliers).where(eq(suppliers.id, agencyId));
    expect(supplier?.balanceHalalas).toBe(18000);
    expect(await journals()).toHaveLength(1);
    expect(await gl('2000')).toBe(-8000);
  });

  it('uses chart labels and reverses a posted cash journal only once, including the cash book', async () => {
    await getTestDb().insert(chartOfAccounts).values([
      { id: agencyId + '-cash', agencyId, code: '1100', nameAr: 'النقد المعتمد', type: 'asset' },
      { id: agencyId + '-equity', agencyId, code: '3100', nameAr: 'رأس المال المعتمد', type: 'equity' },
    ]);
    const { id } = await ok(manualJournal(req({ date: today, source: 'manual', lines: [
      { accountCode: '1100', accountNameAr: 'ليس الاسم المعتمد', bankAccountId: cash, debitHalalas: 1500, creditHalalas: 0 },
      { accountCode: '3100', accountNameAr: 'اسم آخر', debitHalalas: 0, creditHalalas: 1500 },
    ] })));
    const stored = await getTestDb().select().from(journalLines).where(eq(journalLines.entryId, id));
    expect(stored.map(line => line.accountNameAr)).toEqual(expect.arrayContaining(['النقد المعتمد', 'رأس المال المعتمد']));
    expect(await balance(cash)).toBe(1500);
    const reverse = () => reverseManualJournal(req({ reason: 'تصحيح تجريبي' }), { params: { id } });
    const responses = await Promise.all([reverse(), reverse()]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expect(await gl('1100')).toBe(0);
    expect(await balance(cash)).toBe(0);
    expect((await journals()).filter(row => row.source === 'manual_reversal')).toHaveLength(1);
  });

  it('collects an unlinked invoice by cheque and reverses it without assigning another customer', async () => {
    const id = agencyId + 'i';
    await getTestDb().update(invoices).set({ customerId: null, buyerNameAr: 'مشتري تجريبي' }).where(eq(invoices.id, id));
    const { targets } = await ok(chequeTargets(new Request('http://localhost/api/cheques?targets=incoming&q=CQ')));
    expect(targets).toEqual([expect.objectContaining({ id, customerId: null, name: 'مشتري تجريبي' })]);
    const collected = await ok(issue(req({
      invoiceId: id, type: 'incoming', chequeNumber: 'NO-CUSTOMER', bankAccountId: bank, amountHalalas: 1000, issueDate: today,
    })));
    const [paid] = await getTestDb().select().from(invoices).where(eq(invoices.id, id));
    expect(paid).toMatchObject({ customerId: null, paidHalalas: 1000 });
    await ok(update(collected.id, 'bounced', { reason: 'مرتجع' }));
    const [reopened] = await getTestDb().select().from(invoices).where(eq(invoices.id, id));
    expect(reopened).toMatchObject({ customerId: null, paidHalalas: 0 });
  });

  it('posts and reverses a cheque explicitly allocated as an advance to a supplier with no payable', async () => {
    await deposit();
    await getTestDb().update(suppliers).set({ balanceHalalas: 0 }).where(eq(suppliers.id, agencyId));
    const { id } = await ok(issue(req({
      supplierId: agencyId, supplierAdvance: true, type: 'outgoing', chequeNumber: 'ADV',
      bankAccountId: bank, amountHalalas: 2500, issueDate: today,
    })));
    const [advanced] = await getTestDb().select().from(suppliers).where(eq(suppliers.id, agencyId));
    expect(advanced?.balanceHalalas).toBe(-2500);
    expect(await balance()).toBe(7500);
    expect(await gl('2000')).toBe(2500);
    const [voucher] = await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.agencyId, agencyId));
    expect(voucher).toMatchObject({ supplierId: agencyId, amountHalalas: 2500, method: 'check' });
    await ok(update(id, 'bounced', { reason: 'مرتجع' }));
    const [returned] = await getTestDb().select().from(suppliers).where(eq(suppliers.id, agencyId));
    expect(returned?.balanceHalalas).toBe(0);
    expect(await balance()).toBe(10000);
    expect(await gl('2000')).toBe(0);
  });

  it.each([false, true])('posts and settles a linked booking cost (link after creation: %s)', async linkAfterCreation => {
    await deposit();
    await getTestDb().update(suppliers).set({ balanceHalalas: 0 }).where(eq(suppliers.id, agencyId));
    const { bookingId } = await ok(createBooking(req({
      type: 'hotel', customerId: agencyId, customerName: 'عميل', supplierName: 'اسم نصي',
      ...(linkAfterCreation ? {} : { supplierId: agencyId }),
      pricing: { revenueModel: 'principal', totalCost: 5000, totalAmount: 7000 },
    })));
    const [line] = await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId, bookingId));
    const selectSupplier = () => linkBookingLine(req({ action: 'linkSupplier', supplierId: agencyId }), {
      params: { id: bookingId, lineId: line!.id },
    });
    if (linkAfterCreation) await ok(selectSupplier());
    expect((await ok(readBooking(read(), { params: { id: bookingId } }))).booking)
      .toMatchObject({ supplierId: agencyId, supplierName: 'مورد' });
    await ok(invoiceBooking(req({ bookingId })));
    expect((await selectSupplier()).status).toBe(422);
    expect((await spend({ bookingId, expenseCategory: 'supplier', bankAccountId: bank })).status).toBe(422);
    const { id } = await ok(spend({ bookingId, expenseCategory: 'supplier', supplierId: agencyId, bankAccountId: bank }));
    const [voucher] = await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.id, id));
    expect(voucher).toMatchObject({ bookingId, supplierId: agencyId, supplierName: 'مورد' });
    expect(await ok(supplierStatement(read(), { params: { id: agencyId } }))).toMatchObject({
      supplier: { balanceHalalas: 2000 }, documentedHalalas: 2000, differenceHalalas: 0,
    });
    expect(await gl('2000')).toBe(-2000);
  });

  it('allocates an evidenced legacy cash balance exactly once with no GL posting, then posts owner funding', async () => {
    await getTestDb().insert(chartOfAccounts).values({ id: agencyId + 'equity', agencyId,
      code: '3100', nameAr: 'رأس المال', type: 'equity', allowDirectEntry: true });
    const id = agencyId + '-legacy';
    await getTestDb().insert(journalEntries).values({ id, agencyId, date: today, entryNumber: 'LEGACY',
      totalDebitHalalas: 22300, totalCreditHalalas: 22300 });
    await getTestDb().insert(journalLines).values([
      { id: id + 'd', agencyId, entryId: id, accountCode: '1100', accountNameAr: 'نقد', debitHalalas: 22300, creditHalalas: 0 },
      { id: id + 'c', agencyId, entryId: id, accountCode: '3100', accountNameAr: 'رأس مال', debitHalalas: 0, creditHalalas: 22300 },
    ]);
    expect((await ok(inspectAlignment(read()))).balances).toContainEqual({ code: '1100', ledgerHalalas: 22300, booksHalalas: 0, differenceHalalas: 22300 });
    const body = { action: 'align', accountId: cash, amountHalalas: 22300, reference: 'محضر جرد اختبار',
      expectedBalanceHalalas: 0, expectedDifferenceHalalas: 22300 };
    const [one, two] = await Promise.all([settleBalance(req(body)), settleBalance(req(body))]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    expect(await balance(cash)).toBe(22300);
    expect(await gl('1100')).toBe(22300);
    expect(await journals()).toHaveLength(1);
    const funding = { action: 'fund', accountId: bank, amountHalalas: 300000,
      reference: 'إيداع تجريبي', idempotencyKey: crypto.randomUUID() };
    const financed = await ok(settleBalance(req(funding)));
    expect(await ok(settleBalance(req(funding)))).toMatchObject({ id: financed.id, replayed: true });
    expect(await balance()).toBe(300000);
    expect(await gl('1110')).toBe(300000);
    expect(await gl('3100')).toBe(-322300);
  });

  it('reclassifies the legacy unallocated supplier voucher with one adjusting entry and leaves cash intact', async () => {
    const voucher = agencyId + '-voucher';
    const original = agencyId + '-journal';
    await getTestDb().insert(journalEntries).values({ id: original, agencyId, date: today, source: 'payment', sourceId: voucher,
      entryNumber: 'LEGACY-VOUCHER', totalDebitHalalas: 1000, totalCreditHalalas: 1000 });
    await getTestDb().insert(supplierPayments).values({
      id: voucher, agencyId, date: today, method: 'cash', voucherNumber: 'PV-OLD', expenseCategory: 'supplier', journalEntryId: original, amountHalalas: 1000,
    });
    await getTestDb().insert(journalLines).values([
      { id: original + 'd', agencyId, entryId: original, accountCode: '2000', accountNameAr: 'موردون', debitHalalas: 1000, creditHalalas: 0 },
      { id: original + 'c', agencyId, entryId: original, accountCode: '1100', accountNameAr: 'نقد', debitHalalas: 0, creditHalalas: 1000 },
    ]);
    const correct = () => ok(reclassify(req({ reason: 'تصحيح السند التجريبي' }), { params: { id: voucher } }));
    const one = await correct();
    expect(await correct()).toMatchObject({ id: one.id, replayed: true });
    expect(await gl('5400')).toBe(1000);
    expect(await gl('2000')).toBe(0);
    expect(await gl('1100')).toBe(-1000);
    expect(await moves()).toHaveLength(0);
    expect((await undoPay(req({ supplierPaymentId: voucher }))).status).toBe(409);
  });

  it('settles and reverses a receipt against its original bank, once',async()=>{
    const key=crypto.randomUUID();
    const {id}=await ok(receipt({idempotencyKey:key,bankAccountId:bank}));
    await ok(receipt({idempotencyKey:key,bankAccountId:bank}));
    expect(await gl('1110')).toBe(10000);
    expect(await balance()).toBe(10000);
    await account(agencyId+'b2');
    await ok(undoReceipt(req({reason:'اختبار'}),{params:{id}}));
    expect(await balance()).toBe(0);
    expect(await gl('1110')).toBe(0);
    expect((await moves()).map(m=>m.bankAccountId)).toEqual([bank,bank]);
  });
  it('keeps supplier disbursement and reversal in the cash book',async()=>{
    expect((await spend({paymentMethod:'cash',bankAccountId:cash})).status).toBe(422);
    await ok(transact(req({bankAccountId:cash,type:'deposit',date:today,amountHalalas:3000,counterAccountCode:'3100'})));
    const {id}=await ok(spend({paymentMethod:'cash',bankAccountId:cash}));
    expect(await gl('1100')).toBe(0);
    expect(await balance(cash)).toBe(0);
    await ok(undoPay(req({supplierPaymentId:id,reason:'اختبار'})));
    expect(await balance(cash)).toBe(3000);
    expect(await gl('1100')).toBe(3000);
    expect(await moves()).toHaveLength(3);
  });
  it('posts invoice collections once in the matching bank',async()=>{
    await getTestDb().insert(invoices).values({agencyId,id:agencyId,invoiceNumber:agencyId,type:'388',status:'issued',
      issueDate:today,totalHalalas:10000,subtotalHalalas:10000});
    await ok(collect(req({invoiceId:agencyId,paymentMethod:'bank_transfer',bankAccountId:bank,amountHalalas:6000})));
    expect(await gl('1110')).toBe(6000);
    expect(await balance()).toBe(6000);
    expect(await moves()).toHaveLength(1);
  });
  it('does not move a bank balance for a card pending settlement',async()=>{
    await ok(receipt({paymentMethod:'card'}));
    expect(await gl('1115')).toBe(10000);
    expect(await moves()).toHaveLength(0);
  });
  it('requires a choice for two banks and leaves no posting on refusal',async()=>{
    await account(agencyId+'2');
    expect((await receipt()).status).toBe(422);
    expect(await journals()).toHaveLength(0);
    await ok(receipt({bankAccountId:agencyId+'2'}));
    expect(await balance(agencyId+'2')).toBe(10000);
  });
  it('rejects a cash drawer used as the bank for a receipt',async()=>{
    expect((await receipt({bankAccountId:cash})).status).toBe(422);
    expect(await journals()).toHaveLength(0);
  });
  it('rejects an account owned by another agency',async()=>{
    const other=agencyId+'x';
    await getTestDb().insert(agencies).values({id:other,nameAr:'أخرى'});
    try {
      await account(other,'bank',{agencyId:other});
      expect((await receipt({bankAccountId:other})).status).toBe(404);
      expect(await balance(other)).toBe(0);
    } finally {
      await sql(`DELETE FROM bank_accounts WHERE agency_id='${other}'`);
      await sql(`DELETE FROM agencies WHERE id='${other}'`);
    }
  });
  it('rejects legacy standalone transfer legs',async()=>{
    const date=new Date().toISOString();
    const responses=await Promise.all(['transfer_out','transfer_in'].map((type,i)=>
      transact(req({bankAccountId:i?cash:bank,type,amountHalalas:4000,date,reference:'TRF-001'}))));
    console.log('legacy legs',responses.map(r=>r.status),await balance(),await balance(cash),await gl('9001'));
    expect(responses.map(r=>r.status)).toEqual([400,400]);
    expect(await moves()).toHaveLength(0);
  });
  it('posts both sides as one transfer and replays an identical request',async()=>{
    await deposit();
    const key=crypto.randomUUID();
    const result=await Promise.all([ok(transfer({idempotencyKey:key})),ok(transfer({idempotencyKey:key}))]);
    expect(result[0].transferId).toBeTruthy();
    expect(result[1].transferId).toBe(result[0].transferId);
    expect(await balance()).toBe(6000);
    expect(await balance(cash)).toBe(4000);
    expect(await gl('1110')).toBe(6000);
    expect(await gl('1100')).toBe(4000);
    expect(await gl('9001')).toBe(0);
    expect(await journals()).toHaveLength(2);
    expect((await moves()).filter(m=>m.sourceId===result[0].transferId)).toHaveLength(2);
    expect((await transfer({idempotencyKey:key,amountHalalas:2000})).status).toBe(409);
  });
  it('prevents concurrent overspending on transfers',async()=>{
    await deposit();
    const responses=await Promise.all([transfer({amountHalalas:7000}),transfer({amountHalalas:7000})]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,422]);
    expect(await balance()).toBe(3000);
    expect(await balance(cash)).toBe(7000);
  });
  it('rejects transfer to a disabled account without losing the source',async()=>{
    await deposit();
    await getTestDb().update(bankAccounts).set({isActive:false}).where(eq(bankAccounts.id,cash));
    expect((await transfer()).status).toBe(422);
    expect(await balance()).toBe(10000);
    expect(await moves()).toHaveLength(1);
  });
  it('maps movements to the accountId read by the bank page',async()=>{
    await deposit();
    expect((await ok(banking(read()))).transactions[0].accountId).toBe(bank);
  });
  it('rejects unknown direction and pre-cleared new cheques',async()=>{
    expect((await cheque({type:'other'})).status).toBe(400);
    expect((await cheque({status:'cleared'})).status).toBe(400);
    expect(await journals()).toHaveLength(0);
  });
  it('checks the date it actually posts',async()=>{
    const [year,month]=today.split('-').map(Number) as [number,number];
    await getTestDb().insert(accountingPeriods).values({id:agencyId,agencyId,periodYear:year,periodMonth:month,isLocked:true});
    const date='2023-11-01';
    await getTestDb().insert(accountingPeriods).values({id:agencyId+'open',agencyId,periodYear:2023,periodMonth:11,isLocked:false});
    await ok(cheque({issueDate:date}));
    expect((await journals())[0]!.date).toBe(date);
  });
  it('clears an incoming cheque exactly once under concurrent requests',async()=>{
    const {id}=await ok(cheque());
    let jobs!:Promise<Response[]>;
    await getTestDb().transaction(async tx=>{
      await tx.select().from(cheques).where(eq(cheques.id,id)).for('update');
      jobs=Promise.all([update(id,'cleared'),update(id,'cleared')]);
      await new Promise(r=>setTimeout(r,140));
    });
    const responses=await jobs;
    expect(responses.map(r=>r.status).sort()).toEqual([200,422]);
    expect(await balance()).toBe(3500);
    expect(await gl('1125')).toBe(0);
    expect(await gl('1110')).toBe(3500);
    expect(await moves()).toHaveLength(1);
  });
  for(const status of ['bounced','cancelled']) it('restores AR on incoming '+status,async()=>{
    const {id}=await ok(cheque());
    await ok(update(id,status));
    expect(await gl('1125')).toBe(0);
    expect(await gl('1120')).toBe(0);
    expect(await moves()).toHaveLength(0);
  });
  for(const status of ['bounced','cancelled','cleared']) it('settles outgoing '+status+' once',async()=>{
    await deposit();
    const {id}=await ok(cheque({type:'outgoing'}));
    expect(await balance()).toBe(6500);
    await ok(update(id,status));
    const cleared=status==='cleared';
    expect(await balance()).toBe(cleared?6500:10000);
    expect(await gl('1110')).toBe(await balance());
    expect(await gl('2000')).toBe(cleared?3500:0);
    expect((await update(id,'cancelled')).status).toBe(422);
  });
  it('rejects duplicate cheque numbers in the same bank and direction',async()=>{
    const responses=await Promise.all([cheque(),cheque()]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    expect(await journals()).toHaveLength(1);
  });
  it('rolls back the first FX posting if the second counter fails',async()=>{
    await fx();
    const next=counters.getNextJournalNumber;
    const spy=vi.spyOn(counters,'getNextJournalNumber').mockImplementationOnce(next)
      .mockRejectedValueOnce(new Error('simulated second counter failure'));
    expect((await runFx()).status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await journals()).toHaveLength(0);
    expect(await balance(agencyId+'USD')).toBe(37500);
    expect(await balance(agencyId+'EUR')).toBe(37500);
  });
  it('does not silently omit a tracked account missing a rate',async()=>{
    await fx(false);
    expect((await runFx()).status).toBe(422);
    expect(await journals()).toHaveLength(0);
  });
  it('keeps a preview read only and posts two FX changes once',async()=>{
    await fx();
    expect((await ok(runFx(true))).adjustments).toHaveLength(2);
    expect(await journals()).toHaveLength(0);
    await ok(runFx()); await ok(runFx());
    expect(await journals()).toHaveLength(2);
    expect(await gl('4900')).toBe(-2500);
    expect(await gl('5900')).toBe(2500);
    expect(await balance(agencyId+'USD')).toBe(40000);
    expect(await balance(agencyId+'EUR')).toBe(35000);
  });
  it('ties the bank and cash books to the financial statements after a complete cycle',async()=>{
    await ok(receipt());
    await ok(transfer());
    await ok(spend({paymentMethod:'cash'}));
    expect(await balance()).toBe(6000);
    expect(await balance(cash)).toBe(1000);
    expect((await ok(trial(read()))).isBalanced).toBe(true);
    expect((await ok(profit(read()))).netIncome).toBe(-3000);
    expect(await ok(flow(read()))).toMatchObject({cashAndBankChange:7000,netCashChange:7000,isReconciled:true});
    expect(await ok(sheet(read()))).toMatchObject({balanced:true,totalAssets:7000,totalLiabilities:10000,totalEquity:-3000});
  });
});
