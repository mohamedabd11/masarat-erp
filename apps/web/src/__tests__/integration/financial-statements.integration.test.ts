import { POST as undo } from '@/app/api/supplier-payments/reverse/route';
import { POST as manual } from '@/app/api/accounting/journal/route';
import { POST as reverseJournal } from '@/app/api/accounting/journal/[id]/reverse/route';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bankAccounts, bookings, bookingLines, customers, suppliers, chartOfAccounts,
  journalEntries, journalLines, supplierPayments } from '@/lib/schema';
import { GET as trial } from '@/app/api/accounting/trial-balance/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
import { GET as profit } from '@/app/api/reports/pl/route';
import { GET as flow } from '@/app/api/reports/cash-flow/route';
import { GET as draft } from '@/app/api/reports/financial-statements/route';
import { PATCH as saveReview } from '@/app/api/reports/financial-statements/review/route';
import { emptyFinancialReview } from '@/lib/financial-review-model';
import { financialDraftComparisons } from '@/lib/financial-draft-presentation';
import { GET as vat } from '@/app/api/reports/vat-return/route';
import { POST as lock } from '@/app/api/accounting/periods/route';
import { POST as issue } from '@/app/api/invoices/create/route';
import { POST as receive } from '@/app/api/receipts/create/route';
import { POST as pay } from '@/app/api/supplier-payments/create/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'finance-test', agencyId, role: 'owner' }),
}));

const day = (date: string) => vi.setSystemTime(new Date(date + 'T12:00:00Z'));
let agencyId: string, customerId: string, supplierId: string;
const today = '2024-12-31';
const get = (query = '') => new Request('http://localhost/api?' + query);
const range = (day = today) => get('from=' + day + '&to=' + day);
const post = (values: object) => new Request('http://localhost/api', {
  method: 'POST', body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...values }),
});
async function ok(response: Promise<Response>) {
  const res = await response;
  const data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(200);
  return data;
}
const find = (rows: { code: string; balance: number }[], code: string) => rows.find(row => row.code === code);
const account = (code: string, type: string, openingBalanceHalalas = 0, isActive = true) =>
  getTestDb().insert(chartOfAccounts).values({ id: agencyId + code, agencyId, code, type, nameAr: code, openingBalanceHalalas, isActive });

async function entry(dr: string, cr: string, amount: number, date = today, label = dr, posted = true, source = 'manual') {
  const id = crypto.randomUUID();
  await getTestDb().insert(journalEntries).values({ id, agencyId, entryNumber: id, date, isPosted: posted, source,
    totalDebitHalalas: amount, totalCreditHalalas: amount });
  await getTestDb().insert(journalLines).values([
    { id: id + 'd', agencyId, entryId: id, accountCode: dr, accountNameAr: label, debitHalalas: amount },
    { id: id + 'c', agencyId, entryId: id, accountCode: cr, accountNameAr: cr, creditHalalas: amount },
  ]);
}

async function book(price: number, cost = 0, tax = 0) {
  const id = crypto.randomUUID();
  await getTestDb().insert(bookings).values({ id, agencyId, customerId, bookingNumber: id, serviceType: 'hotel',
    totalPriceHalalas: price + tax, costPriceHalalas: cost });
  await getTestDb().insert(bookingLines).values({ id: id + 'l', agencyId, bookingId: id, supplierId,
    serviceType: 'hotel', description: 'Room', revenueModel: 'principal', vatCategory: tax ? 'S' : 'O',
    vatRateBps: tax ? 1500 : 0, vatHalalas: tax, unitPriceExclVatHalalas: price, totalPriceExclVatHalalas: price,
    unitCostHalalas: cost, totalCostHalalas: cost });
  return id;
}

describe.skipIf(SKIP_IF_NO_DB)('five financial statements on PostgreSQL', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    day(today);
    agencyId = 'statements-' + crypto.randomUUID();
    customerId = agencyId + '-customer';
    supplierId = agencyId + '-supplier';
    await getTestDb().insert(agencies).values({ id: agencyId, nameAr: 'اختبار', isVatRegistered: true });
    await getTestDb().insert(customers).values({ id: customerId, agencyId, nameAr: 'عميل' });
    await getTestDb().insert(suppliers).values({ id: supplierId, agencyId, nameAr: 'مورد' });
  });

  it('compares posted periods, reconciles actual cash balances and separates closing entries from the result', async () => {
    for (const [code, type, subtype, opening] of [
      ['1100', 'asset', 'current_asset', 10000], ['3100', 'equity', 'equity', 10000],
      ['3200', 'equity', 'equity', 0], ['4100', 'revenue', 'operating_revenue', 0],
      ['5500', 'expense', 'cost_of_sales', 0],
    ] as const) {
      await account(code, type, opening);
      await getTestDb().update(chartOfAccounts).set({ subType: subtype }).where(eq(chartOfAccounts.id, agencyId + code));
    }
    await entry('1100', '4100', 2000, '2023-12-31');
    await entry('4100', '3200', 2000, '2023-12-31', 'Close prior income', true, 'closing');
    await entry('1100', '4100', 3000);
    await entry('5500', '1100', 1000);
    await entry('4100', '3200', 3000, today, 'Close revenue', true, 'closing');
    await entry('3200', '5500', 1000, today, 'Close costs', true, 'closing');
    await entry('1100', '4100', 999999, today, 'Unposted', false);
    await entry('1100', '4100', 999999, '2025-01-01');

    const review=emptyFinancialReview();
    review.classes={'1100':'current_asset','4100':'operating_revenue','5500':'cost_of_sales'};
    for(const year of [2023,2024])await ok(saveReview(new Request('http://localhost/api/reports/financial-statements/review',{
      method:'PATCH',body:JSON.stringify({period:{from:`${year}-01-01`,to:`${year}-12-31`},review,expectedRevision:0,
        reason:'Dated synthetic opening ledger',historical:{action:'record',basis:{method:'dated_chart_opening',effectiveOn:'2023-01-01',
          ledgerReference:'Test opening ledger',classificationReference:'Test period classes',approvalReference:'Test approval'}}}),
    })));
    const data = await ok(draft(get('from=2024-01-01&to=2024-12-31')));
    expect(data).toMatchObject({ status: 'draft', accountingReview: 'required', oci: 'unassessed',
      comparisonPeriod: { from: '2023-01-01', to: '2023-12-31' },
      current: { position: { totalAssets: 14000, totalEquity: 14000, balanced: true },
        income: { netIncome: 2000, grossProfit: 2000 },
        cash: { opening: 12000, closing: 14000, netCashChange: 2000, ledgerDifference: 0, isReconciled: true },
        equity: { totals: { opening: 12000, closing: 14000, periodResult: 2000, closingTransfer: 0 },
          classificationPending: false, difference: 0, resultDifference: 0 } },
      comparison: { position: { totalAssets: 12000 }, cash: { opening: 10000, closing: 12000 }, income: { netIncome: 2000 } },
    });
    expect(data.current.position.assetGroups[0]).toMatchObject({ key: 'current_asset', total: 14000 });
    expect(data.current.equity.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: '3200', closingTransfer: 2000, closing: 4000 }),
      expect.objectContaining({ code: 'unclosed-result', periodResult: 2000, closingTransfer: -2000, closing: 0 }),
    ]));
    const existing = await ok(trial(get('from=2024-01-01&asOf=2024-12-31')));
    expect(existing.rows[0]).not.toHaveProperty('closingNetCredit');
    expect(existing.rows[0]).not.toHaveProperty('nonClosingActivity');
  });

  it('keeps missing history, undeclared maturity and offsetting owner entries visible for review', async () => {
    await account('1100', 'asset');
    await account('3100', 'equity');
    await account('4990', 'revenue');
    await entry('1100', '4990', 250);
    await entry('1100', '3100', 100);
    await entry('3100', '1100', 100);
    const data = await ok(draft(get('from=2024-02-29&to=2024-12-31')));
    expect(data).toMatchObject({ comparisonPeriod: { from: '2023-02-28', to: '2023-12-31' }, comparison: null,
      current: { income: { grossProfit: null }, equity: { classificationPending: true, totals: { pendingClassification: 0 } } } });
    expect(data.current.position.assetGroups).toEqual(expect.arrayContaining([expect.objectContaining({ key: 'asset_unclassified', total: 250 })]));
    const [position] = financialDraftComparisons(data, false);
    expect(position?.rows.find(row => row.key === 'assets')).toMatchObject({ current: 250, comparative: null });
    expect((await draft(get('from=2024-01-01&to=2024-12-31&compareFrom=2023-12-01&compareTo=2024-01-01'))).status).toBe(400);
  });

  it('uses the declared current-asset subtype for 1990 instead of leaving an artificial -8 cash difference',async()=>{
    await account('1990','asset');await account('4990','revenue');
    await getTestDb().update(chartOfAccounts).set({subType:'current_asset'}).where(eq(chartOfAccounts.id,agencyId+'1990'));
    await entry('1990','4990',800);
    const report=await ok(flow(range()));
    expect(report).toMatchObject({operating:{netIncome:800,total:0},netCashChange:0,cashAndBankChange:0,difference:0,isReconciled:true,unclassified:[]});
    expect(report.operating.adjustments).toEqual(expect.arrayContaining([expect.objectContaining({amount:-800})]));
    expect(find((await ok(sheet(get('asOf='+today)))).assets,'1990')?.balance).toBe(800);
    const historical=await ok(draft(range()));
    expect(historical.current.cash).toMatchObject({closing:0,ledgerDifference:-800,unclassifiedNet:-800,
      unexplainedDifference:0,isReconciled:false,unclassified:[{code:'1990',amount:-800}]});
    const cash=financialDraftComparisons(historical,false).find(section=>section.key==='cash');
    expect(cash?.rows.find(row=>row.key==='unexplained-cash-difference')).toMatchObject({current:0});
  });

  it('keeps an unknown custom asset without a subtype visible for review',async()=>{
    await account('1990','asset');await account('4990','revenue');
    await entry('1990','4990',800);
    expect(await ok(flow(range()))).toMatchObject({difference:-800,isReconciled:false,unclassified:[{code:'1990',amount:-800}]});
  });

  it('preserves established code classification for legacy free-text subtypes',async()=>{
    await account('1600','asset');
    await getTestDb().update(chartOfAccounts).set({subType:'legacy_fixed_asset'}).where(eq(chartOfAccounts.id,agencyId+'1600'));
    await entry('1600','1110',1000);
    expect(await ok(flow(range()))).toMatchObject({investing:{total:-1000},cashAndBankChange:-1000,difference:0,isReconciled:true});
  });

  it('respects custom non-current subtypes when excluding a directly financed non-cash acquisition',async()=>{
    await account('1991','asset');await account('2291','liability');
    await getTestDb().update(chartOfAccounts).set({subType:'non_current_asset'}).where(eq(chartOfAccounts.id,agencyId+'1991'));
    await getTestDb().update(chartOfAccounts).set({subType:'non_current_liability'}).where(eq(chartOfAccounts.id,agencyId+'2291'));
    await entry('1991','2291',9000);
    expect(await ok(flow(range()))).toMatchObject({operating:{total:0},investing:{total:0},financing:{total:0},cashAndBankChange:0,difference:0,isReconciled:true});
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const table of ['bank_transactions', 'bank_accounts', 'accounting_periods', 'idempotency_keys', 'audit_log', 'supplier_payments',
      'payments', 'receipt_vouchers', 'invoices', 'journal_lines', 'journal_entries', 'booking_lines', 'bookings',
      'customers', 'suppliers', 'chart_of_accounts', 'agency_counters']) {
      await sql(`DELETE FROM ${table} WHERE agency_id = '${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id = '${agencyId}'`);
  });
  afterAll(closeTestDb);

  const expense = () => ok(pay(post({ expenseCategory: 'other', payeeName: 'مورد', paymentMethod: 'cash',
    amountHalalas: 2300, vatAmountHalalas: 300 })));
  const reverse = (id: string) => ok(undo(post({ supplierPaymentId: id, reason: 'تصحيح' })));
  const next = '2025-01-01';
  async function funded() {
    await getTestDb().insert(bankAccounts).values({ agencyId, id: agencyId, type: 'cash', nameAr: 'صندوق' });
    const { invoiceId } = await ok(issue(post({ bookingId: await book(20000, 10000, 3000) })));
    await ok(receive(post({ invoiceId, paymentMethod: 'cash', bankAccountId: agencyId,
      amountHalalas: 15000, customerNameAr: 'عميل' })));
    return expense();
  }

  it('ties a credit sale, partial collection and taxable overhead to all five statements across closing', async () => {
    const { id } = await funded();
    const result = await sql(`SELECT sum(l.debit_halalas)::int dr, sum(l.credit_halalas)::int cr,
      sum(l.debit_halalas-l.credit_halalas) FILTER (WHERE account_code='1100')::int cash,
      sum(l.debit_halalas-l.credit_halalas) FILTER (WHERE account_code='1120')::int ar,
      sum(l.credit_halalas-l.debit_halalas) FILTER (WHERE account_code IN ('2200','1230'))::int vat
      FROM journal_lines l JOIN journal_entries j ON j.id=l.entry_id AND j.agency_id=l.agency_id
      WHERE j.agency_id='${agencyId}' AND j.is_posted AND j.date='${today}'`);
    expect(result.rows[0]).toEqual({ dr: 50300, cr: 50300, cash: 12700, ar: 8000, vat: 2700 });
    expect(await ok(trial(get('asOf=' + today)))).toMatchObject({ grandTotalDebit: 50300, grandTotalCredit: 50300, isBalanced: true });
    for (const closed of [false, true]) {
      if (closed) {
        for (let month = 1; month <= 12; month++) await ok(lock(post({ year: 2024, month, isLocked: true })));
      }
      const bs = await ok(sheet(get('asOf=' + today)));
      expect(bs).toMatchObject({ totalAssets: 21000, totalLiabilities: 13000, totalEquity: 8000,
        netProfit: closed ? 0 : 8000, balanced: true });
      expect(find(bs.equity, closed ? '3200' : '3900')?.balance).toBe(8000);
      expect(await ok(profit(range()))).toMatchObject({ totalRevenue: 20000, totalExpenses: 12000, netIncome: 8000 });
      expect(await ok(flow(range()))).toMatchObject({ operating: { netIncome: 8000, total: 12700 },
        netCashChange: 12700, cashAndBankChange: 12700, isReconciled: true });
      expect(await ok(vat(range()))).toMatchObject({ summary: { standardRatedSales: 20000, inputVat: 300,
        outputVat: 3000, netVatDue: 2700 }, reconciliation: { reconciled: true } });
    }
    day(next);
    await reverse(id);
    const tb = await ok(trial(get('from=' + next + '&asOf=' + next)));
    expect(find(tb.rows, '1100')).toMatchObject({ openDebit: 12700, periodDebit: 2300, balance: 15000 });
    expect(tb.isBalanced).toBe(true);
    expect(await ok(sheet(get('asOf=' + next)))).toMatchObject({ totalAssets: 23000, totalLiabilities: 13000,
      totalEquity: 10000, netProfit: 2000, balanced: true });
    expect((await ok(profit(range(next)))).netIncome).toBe(2000);
    expect((await ok(flow(range(next)))).netCashChange).toBe(2300);
    expect((await ok(vat(range(next)))).summary.netVatDue).toBe(300);
  });

  it('reports purchases excluding the input tax booked on that voucher', async () => {
    await funded();
    await entry('1230', '2000', 45);
    const result = await ok(vat(range()));
    expect(result.summary.inputVat).toBe(345);
    expect(result.purchases.netAmount).toBe(2000);
  });

  it('flags a missing journal without adding an unposted voucher to the base', async () => {
    await funded();
    await getTestDb().insert(supplierPayments).values({
      agencyId, id: crypto.randomUUID(), amountHalalas: 9000, payeeName: 'مورد', method: 'cash', date: today,
    });
    expect((await ok(vat(range()))).purchases).toMatchObject({
      count: 1, unmatchedCount: 1, netAmount: 2000, linkedInputVat: 300, vatAmount: 300,
    });
  });

  it('separates linked voucher VAT from other input VAT journals', async () => {
    await funded();
    await entry('1230', '2000', 45);
    expect((await ok(vat(range()))).purchases).toMatchObject({
      netAmount: 2000, linkedInputVat: 300, vatAmount: 345, inputVatDifference: 45, unmatchedCount: 0,
    });
  });

  it('cancels both sides of a same-period supplier reversal', async () => {
    await reverse((await funded()).id);
    expect(await ok(vat(range()))).toMatchObject({ purchases: { netAmount: 0, vatAmount: 0 }, summary: { netVatDue: 3000 } });
  });

  it('shows both posted sides of a manual reversal as gross trial-balance activity', async () => {
    await entry('1500', '3200', 1200);
    const [original] = await getTestDb().select({ id: journalEntries.id }).from(journalEntries)
      .where(eq(journalEntries.agencyId, agencyId));
    await ok(reverseJournal(post({ reason: 'تصحيح القيد' }), { params: { id: original!.id } }));
    await entry('1500', '3200', 900, today, 'Unposted', false);
    await entry('1500', '3200', 500, '2024-12-30');
    const report = await ok(trial(get(`from=${today}&asOf=${today}`)));
    expect(report).toMatchObject({ grandPeriodDebit: 2400, grandPeriodCredit: 2400,
      grandTotalDebit: 2900, grandTotalCredit: 2900, isBalanced: true });
    expect(find(report.rows, '1500')).toMatchObject({ periodDebit: 1200, periodCredit: 1200, openDebit: 500, balance: 500 });
  });

  it('keeps the original base in December and subtracts it in January', async () => {
    const { id } = await funded();
    day(next);
    await reverse(id);
    const a = await ok(vat(range())), b = await ok(vat(range(next)));
    expect([a.purchases.netAmount, a.summary.inputVat, b.purchases.netAmount, b.summary.inputVat])
      .toEqual([2000, 300, -2000, -300]);
  });

  it('excludes a non-cash equipment acquisition financed directly by long-term debt', async () => {
    await account('1600', 'asset');
    await account('2600', 'liability');
    await ok(manual(post({ date: today, lines: [
      { accountCode: '1600', accountNameAr: 'معدات', debitHalalas: 9000, creditHalalas: 0 },
      { accountCode: '2600', accountNameAr: 'قرض', debitHalalas: 0, creditHalalas: 9000 },
    ] })));
    expect(await ok(sheet(get('asOf=' + today)))).toMatchObject({ totalAssets: 9000, totalLiabilities: 9000 });
    expect(await ok(flow(range()))).toMatchObject({ investing: { total: 0 }, financing: { total: 0 },
      cashAndBankChange: 0, isReconciled: true });
  });

  it('identifies a blended cash and debt journal needing source documents',async () =>{
    await account('1600', 'asset');
    await account('2600', 'liability');
    await account('1110', 'asset');
    await entry('1110', '3100', 3000, '2024-12-30');
    await ok(manual(post({ date: today, lines: [
      { accountCode: '1600', accountNameAr: 'معدات', debitHalalas: 9000, creditHalalas: 0 },
      { accountCode: '2600', accountNameAr: 'تمويل مباشر', debitHalalas: 0, creditHalalas: 6000 },
      { accountCode: '1110', accountNameAr: 'بنك', debitHalalas: 0, creditHalalas: 3000 },
    ] })));
    expect(await ok(flow(range()))).toMatchObject({ cashAndBankChange: -3000, difference: 0,
      mixedFinancingCount: 1, isReconciled: false });
    expect(await ok(flow(range(next)))).toMatchObject({ mixedFinancingCount: 0, isReconciled: true });
  });

  it('keeps real cash transactions even if separate cash movements net to zero', async () => {
    await entry('1110', '2600', 9000);
    await entry('1600', '1110', 9000);
    expect(await ok(flow(range()))).toMatchObject({ investing: { total: -9000 }, financing: { total: 9000 },
      cashAndBankChange: 0, isReconciled: true });
  });

  it('separates financed assets from real cash in the same accounts and period', async () => {
    await entry('1600', '2600', 9000);
    await entry('1110', '2600', 4000);
    await entry('1600', '1110', 2000);
    await entry('1110', '4100', 100, today, 'draft', false);
    await entry('1110', '4100', 900, next);
    expect(await ok(flow(range()))).toMatchObject({ investing: { total: -2000 }, financing: { total: 4000 },
      cashAndBankChange: 2000, isReconciled: true });
  });

  it('keeps accounts with different chart types in operating income', async () => {
    await account('1600', 'expense');
    await account('2600', 'revenue');
    await entry('1600', '2600', 9000);
    await entry('1600', '2000', 500);
    expect(await ok(profit(range()))).toMatchObject({ totalExpenses: 9500, totalRevenue: 9000 });
    expect((await ok(flow(range()))).operating.netIncome).toBe(-500);
  });

  it('rejects an unsafe sum even when each income account is safe', async () => {
    await entry('1120', '4100', 2 ** 52);
    await entry('1120', '4200', 2 ** 52 + 1);
    expect((await profit(range())).status).toBe(422);
  });

  it('rejects an unsafe VAT difference between two individually safe controls', async () => {
    await entry('1120', '2200', 2 ** 52);
    await entry('1120', '1230', 2 ** 52 + 1);
    expect((await vat(range())).status).toBe(422);
  });

  for (const [name, handler, code] of [['P&L', profit, '4100'], ['VAT', vat, '2200']] as const) {
    it('rejects totals outside safe halala precision for ' + name, async () => {
      for (const amount of [2 ** 52, 2 ** 52, 1]) await entry('1120', code, amount);
      expect((await handler(range())).status).toBe(422);
    });
  }
});
