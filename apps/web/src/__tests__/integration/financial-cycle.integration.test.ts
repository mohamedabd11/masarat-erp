import { POST as directSale } from '@/app/api/invoices/create-direct/route';
import { POST as manual } from '@/app/api/accounting/journal/route';
import { POST as runSchedule } from '@/app/api/recurring-invoices/[id]/route';
import { POST as schedule } from '@/app/api/recurring-invoices/route';
import { generateDueRecurringInvoices } from '@/lib/recurring';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, agencyFeatures, bookings, bookingLines, customers, suppliers, chartOfAccounts,
  journalEntries, journalLines, invoices, recurringInvoices, accountingPeriods } from '@/lib/schema';
import { GET as trial } from '@/app/api/accounting/trial-balance/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
import { GET as profit } from '@/app/api/reports/pl/route';
import { GET as flow } from '@/app/api/reports/cash-flow/route';
import { GET as vat } from '@/app/api/reports/vat-return/route';
import { GET as chart } from '@/app/api/accounting/coa/route';
import { POST as lock } from '@/app/api/accounting/periods/route';
import { POST as issue } from '@/app/api/invoices/create/route';
import { POST as debit } from '@/app/api/invoices/debit-note/route';
import { POST as receive } from '@/app/api/receipts/create/route';
import { POST as pay } from '@/app/api/supplier-payments/create/route';
import { POST as refund } from '@/app/api/refunds/process/route';
import { GET as readCustomer, PATCH as updateCustomer } from '@/app/api/customers/[id]/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'finance-test', agencyId, role: 'owner' }),
}));

let agencyId: string, customerId: string, supplierId: string;
const today = new Date().toISOString().slice(0, 10);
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

async function entry(dr: string, cr: string, amount: number, date = today, label = dr, posted = true) {
  const id = crypto.randomUUID();
  await getTestDb().insert(journalEntries).values({ id, agencyId, entryNumber: id, date, isPosted: posted,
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
const invoice = (bookingId: string) => issue(post({ bookingId }));
const limit = (creditLimitHalalas: number, openingBalanceHalalas = 0) => getTestDb().update(customers)
  .set({ creditLimitHalalas, openingBalanceHalalas }).where(eq(customers.id, customerId));
const charge = (amount: number, originalInvoiceId?: string) => debit(post({ customerId, originalInvoiceId,
  reason: 'تعديل', lines: [{ descriptionAr: 'خدمة', quantity: 1, unitPriceHalalas: amount }] }));
const close = (month = 12, isLocked = true) => lock(post({ year: 2024, month, isLocked }));
async function closeYear() {
  await getTestDb().insert(accountingPeriods).values(Array.from({ length: 11 }, (_, i) => ({
    id: crypto.randomUUID(), agencyId, periodYear: 2024, periodMonth: i + 1, isLocked: true,
  })));
  await ok(close());
}

describe.skipIf(SKIP_IF_NO_DB)('financial statements and customer limits on PostgreSQL', () => {
  beforeEach(async () => {
    agencyId = 'cycle-' + crypto.randomUUID();
    customerId = agencyId + '-customer';
    supplierId = agencyId + '-supplier';
    await getTestDb().insert(agencies).values({ id: agencyId, nameAr: 'اختبار' });
    await getTestDb().insert(customers).values({ id: customerId, agencyId, nameAr: 'عميل' });
    await getTestDb().insert(suppliers).values({ id: supplierId, agencyId, nameAr: 'مورد' });
  });
  afterEach(async () => {
    for (const table of ['recurring_invoices', 'agency_features', 'accounting_periods', 'idempotency_keys', 'audit_log', 'supplier_payments',
      'payments', 'receipt_vouchers', 'invoices', 'journal_lines', 'journal_entries', 'booking_lines', 'bookings',
      'customers', 'suppliers', 'chart_of_accounts', 'agency_counters']) {
      await sql(`DELETE FROM ${table} WHERE agency_id = '${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id = '${agencyId}'`);
  });
  afterAll(closeTestDb);

  it('does not treat a credit sale as a cash receipt', async () => {
    await ok(invoice(await book(20000, 10000)));
    expect((await ok(profit(range()))).netIncome).toBe(10000);
    expect(await ok(flow(range()))).toMatchObject({ cashAndBankChange: 0, netCashChange: 0, isReconciled: true });
  });

  it('snapshots the B2B buyer on a discounted direct invoice and posts VAT on the discounted net', async () => {
    await getTestDb().update(agencies).set({ isVatRegistered: true, vatRate: 15 }).where(eq(agencies.id, agencyId));
    const buyerVatNumber = '300010000000003';
    const buyerAddress = {
      streetName: 'شارع الاختبار', buildingNumber: '1234', district: 'حي الاختبار',
      city: 'الرياض', postalCode: '12345', countryCode: 'SA',
    };
    const { id } = await ok(directSale(post({
      customerId, buyerNameAr: 'عميل', buyerVatNumber, buyerAddress,
      lines: [{ serviceType: 'flight', descriptionAr: 'خدمة', quantity: 2, unitPriceHalalas: 10000, unitDiscountHalalas: 2000 }],
    })));
    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, id));
    expect(invoice).toMatchObject({
      customerId, buyerVatNumber, buyerAddress, subtotalHalalas: 16000, vatHalalas: 2400, totalHalalas: 18400,
      items: [expect.objectContaining({ unitPriceHalalas: 8000, unitDiscountHalalas: 2000 })],
    });
    expect(await ok(profit(range()))).toMatchObject({ totalRevenue: 16000, netIncome: 16000 });
    expect((await ok(trial(get()))).isBalanced).toBe(true);
  });

  it('fills the invoice from the current company profile and preserves the issued address after edits', async () => {
    const context = { params: { id: customerId } };
    const nationalAddress = {
      streetName: 'شارع الشركة', buildingNumber: '1234', district: 'حي الاختبار',
      city: 'الرياض', postalCode: '12345', countryCode: 'SA',
    };
    const vatNumber = '300020000000003';
    const save = (body: object) => updateCustomer(new Request('http://localhost/api', {
      method: 'PATCH', body: JSON.stringify(body),
    }), context);
    await ok(save({ vatNumber, nationalAddress }));
    expect((await ok(readCustomer(get('view=billing'), context))).customer).toMatchObject({ vatNumber, nationalAddress });
    expect((await save({ nationalAddress: { ...nationalAddress, postalCode: '999' } })).status).toBe(422);
    const { id } = await ok(directSale(post({ customerId, buyerNameAr: 'شركة اختبار',
      lines: [{ serviceType: 'hotel', descriptionAr: 'خدمة', quantity: 1, unitPriceHalalas: 1300 }],
    })));
    await ok(save({ nationalAddress: { ...nationalAddress, streetName: 'شارع جديد' } }));
    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, id));
    expect(invoice).toMatchObject({ buyerVatNumber: vatNumber, buyerAddress: nationalAddress });
  });

  it('ties a sale, collection, supplier settlement and partial refund to independent ledger sums', async () => {
    const bookingId = await book(20000, 10000);
    const { invoiceId } = await ok(invoice(bookingId));
    await ok(receive(post({ invoiceId, paymentMethod: 'cash', amountHalalas: 20000, customerNameAr: 'عميل' })));
    await ok(pay(post({ supplierId, bookingId, expenseCategory: 'supplier', payeeName: 'مورد', paymentMethod: 'cash', amountHalalas: 4000 })));
    await ok(refund(post({ bookingId, originalInvoiceId: invoiceId, refundAmountHalalas: 5000, cancellationFeeHalalas: 0, reason: 'تعديل' })));
    const { rows: [row] } = await sql(`SELECT sum(debit_halalas-credit_halalas)::int AS net,
      sum(debit_halalas-credit_halalas) FILTER (WHERE account_code IN ('1100','1110'))::int AS cash,
      sum(credit_halalas-debit_halalas) FILTER (WHERE account_code='2000')::int AS payable,
      sum(credit_halalas-debit_halalas) FILTER (WHERE account_code IN ('4100','5000'))::int AS income
      FROM journal_lines WHERE agency_id='${agencyId}'`);
    expect(row).toEqual({ net: 0, cash: 11000, payable: 3500, income: 7500 });
    expect((await ok(trial(get()))).isBalanced).toBe(true);
    expect(await ok(profit(range()))).toMatchObject({ netIncome: row.income, totalRevenue: 15000, totalExpenses: 7500 });
    expect(await ok(flow(range()))).toMatchObject({ netCashChange: row.cash, cashAndBankChange: row.cash, isReconciled: true });
    expect(await ok(sheet(get()))).toMatchObject({ balanced: true, totalAssets: row.cash, totalLiabilities: row.payable, totalEquity: row.income });
  });

  it('consolidates renamed accounts without losing one of the postings', async () => {
    await entry('1100', '4100', 5000, today, 'صندوق');
    await entry('1100', '4100', 7000, today, 'النقدية');
    expect(await ok(sheet(get()))).toMatchObject({ totalAssets: 12000, totalEquity: 12000, balanced: true });
  });

  it('carries the signed net before the range into the opening columns', async () => {
    await account('1100', 'asset', 200);
    await account('3100', 'equity', 200);
    await entry('1100', '4100', 900, '2024-01-01');
    await entry('5200', '1100', 400, '2024-01-02');
    await entry('5200', '1100', 300, '2024-02-01');
    await entry('1100', '4100', 800, '2024-03-01');
    const tb = await ok(trial(get('from=2024-02-01&asOf=2024-02-29')));
    expect(find(tb.rows, '1100')).toMatchObject({ openDebit: 700, openCredit: 0, periodDebit: 0, periodCredit: 300, balance: 400 });
    expect(find(tb.rows, '4100')).toMatchObject({ openCredit: 900, periodCredit: 0 });
    expect(tb.isBalanced).toBe(true);
    expect((await ok(sheet(get('asOf=2024-02-29')))).totalAssets).toBe(400);
  });

  it('keeps disabled account openings and their actual type', async () => {
    await account('old.bank', 'asset', 800, false);
    await account('3100', 'equity', 800);
    await entry('old.bank', '4100', 100);
    const tb = await ok(trial(get()));
    expect(find(tb.rows, 'old.bank')).toMatchObject({ type: 'asset', balance: 900 });
    expect(tb.isBalanced).toBe(true);
  });

  it('supports turnover exceeding a signed 32-bit sum in halalas', async () => {
    await entry('1100', '4100', 1500000000);
    await entry('1100', '4100', 1000000000);
    expect(await ok(trial(get()))).toMatchObject({ grandTotalDebit: 2500000000, grandTotalCredit: 2500000000 });
  });

  it('shows only posted current amounts in the chart', async () => {
    await account('1100', 'asset');
    await entry('1100', '4100', 500);
    await entry('1100', '4100', 800, today, '1100', false);
    await entry('1100', '4100', 900, '2099-12-31');
    expect((await ok(chart(get()))).accounts[0].balanceHalalas).toBe(500);
  });

  it('classifies payroll, rounding, custom income and deferred revenue consistently', async () => {
    await account('fees.travel', 'revenue');
    await entry('1110', 'fees.travel', 5000);
    await entry('6100', '1110', 1200);
    await entry('8399', '1110', 1);
    await entry('1110', '3201', 700);
    expect((await ok(profit(range()))).netIncome).toBe(3799);
    expect(await ok(flow(range()))).toMatchObject({ operating: { netIncome: 3799, total: 4499 }, cashAndBankChange: 4499, isReconciled: true });
  });

  it('treats unsettled POS, cheques and advances as noncash until settled', async () => {
    for (const code of ['1115', '1125', '1130', '1140']) await entry(code, '1110', 100);
    await entry('1110', '1115', 70);
    expect(await ok(flow(range()))).toMatchObject({ netCashChange: -330, cashAndBankChange: -330, isReconciled: true });
  });

  it('does not hide one unclassified halala', async () => {
    await account('custom.asset', 'asset');
    await entry('custom.asset', '1110', 1);
    expect(await ok(flow(range()))).toMatchObject({ cashAndBankChange: -1, isReconciled: false, difference: -1 });
  });

  it('separates capital, fixed assets and loans from operations', async () => {
    await entry('1110', '3100', 10000);
    await entry('1110', '2600', 2000);
    await entry('1600', '1110', 7000);
    expect(await ok(flow(range()))).toMatchObject({ operating: { total: 0 }, financing: { total: 12000 },
      investing: { total: -7000 }, netCashChange: 5000, cashAndBankChange: 5000, isReconciled: true });
  });

  it('recognizes prior-year retained earnings and suspense income without a local chart row', async () => {
    await entry('1100', '3202', 3000);
    await entry('1100', '9001', 800);
    expect(await ok(sheet(get()))).toMatchObject({ totalEquity: 3800, totalLiabilities: 0, netProfit: 800 });
    expect((await ok(profit(range()))).netIncome).toBe(800);
    expect(find((await ok(trial(get()))).rows, '3202')).toMatchObject({ type: 'equity' });
  });

  it('closes chart-defined P&L accounts and leaves period profit readable', async () => {
    await account('custom.revenue', 'revenue');
    await account('custom.expense', 'expense');
    await entry('1110', 'custom.revenue', 7000, '2024-01-01');
    await entry('custom.expense', '1110', 2000, '2024-02-01');
    await closeYear();
    await ok(close());
    const tb = await ok(trial(get('asOf=2024-12-31')));
    expect(find(tb.rows, '3200')).toMatchObject({ balance: 5000 });
    expect(find(tb.rows, 'custom.revenue')).toMatchObject({ balance: 0 });
    expect((await ok(profit(get('from=2024-01-01&to=2024-12-31')))).netIncome).toBe(5000);
    expect(await ok(sheet(get('asOf=2024-12-31')))).toMatchObject({ totalEquity: 5000, netProfit: 0, balanced: true });
  });

  it('separates carried earnings and open-year income after closing', async () => {
    await entry('1100', '4100', 900, '2024-01-01');
    await closeYear();
    await entry('1100', '4100', 300, '2025-01-01');
    const bs = await ok(sheet(get('asOf=2025-01-01')));
    expect(bs).toMatchObject({ netProfit: 300, totalEquity: 1200, balanced: true });
    expect(find(bs.equity, '3200')).toMatchObject({ balance: 900 });
  });

  it('requires reopening December before altering an earlier locked month', async () => {
    await entry('1100', '4100', 900, '2024-01-01');
    await closeYear();
    expect((await close(2, false)).status).toBe(409);
    await ok(close(12, false));
    await ok(close(2, false));
    expect((await close()).status).toBe(422);
  });

  it('ties VAT on a taxed sale and input VAT to the trial balance', async () => {
    await getTestDb().update(agencies).set({ isVatRegistered: true }).where(eq(agencies.id, agencyId));
    await ok(invoice(await book(10000, 0, 1500)));
    await entry('1230', '1110', 200);
    expect((await ok(vat(range()))).summary).toMatchObject({ outputVat: 1500, inputVat: 200, netVatPayable: 1300 });
    const tb = await ok(trial(get()));
    expect(find(tb.rows, '2200')?.balance).toBe(1500);
    expect(find(tb.rows, '1230')?.balance).toBe(200);
  });

  for (const [name, handler, query] of [
    ['trial', trial, 'from=2025-01-01&asOf=2024-01-01'],
    ['sheet', sheet, 'asOf=2025-02-29'],
    ['flow', flow, 'from=2024-02-31&to=2024-03-01'],
    ['profit', profit, 'from=2024-02-01&to=2024-01-01'],
  ] as const) it(name + ' rejects invalid report periods', async () => {
    expect((await handler(get(query))).status).toBe(400);
  });

  it('honors financial report revocation on cash flow', async () => {
    await getTestDb().insert(agencyFeatures).values({ id: agencyId, agencyId, featureKey: 'financial_reports',
      overrideType: 'revoke', enabledBy: 'test' });
    expect((await flow(range())).status).toBe(403);
  });

  it('includes opening debt, allowing exact equality only', async () => {
    await limit(10000, 2000);
    expect((await invoice(await book(8001))).status).toBe(400);
    await ok(invoice(await book(8000)));
    expect(await getTestDb().select().from(invoices).where(eq(invoices.agencyId, agencyId))).toHaveLength(1);
  });

  it('includes linked and standalone debit notes in the limit', async () => {
    await limit(10000);
    const { invoiceId } = await ok(invoice(await book(9000)));
    expect((await charge(1001, invoiceId)).status).toBe(400);
    await ok(charge(1000, invoiceId));
    expect((await charge(1)).status).toBe(400);
  });

  it('serializes competing sales for a single credit limit', async () => {
    await limit(10000);
    const ids = await Promise.all([book(7000), book(7000)]);
    // Hold the customer row until both handlers have started. With no credit
    // lock both requests can approve the same available balance before insert.
    let pending: Promise<Response[]> | undefined;
    await getTestDb().transaction(async tx => {
      await tx.select().from(customers).where(eq(customers.id, customerId)).for('update');
      pending = Promise.all(ids.map(invoice));
      await new Promise(resolve => setTimeout(resolve, 120));
    });
    const responses = await pending!;
    expect(responses.map(r => r.status).sort()).toEqual([200, 400]);
    expect(await getTestDb().select().from(invoices).where(eq(invoices.agencyId, agencyId))).toHaveLength(1);
    expect(await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId))).toHaveLength(1);
  });

  const direct = (amount: number) => directSale(post({ customerId, buyerNameAr: 'عميل',
    lines: [{ serviceType: 'hotel', descriptionAr: 'غرفة', quantity: 1, unitPriceHalalas: amount }] }));
  const template = (extra = {}) => schedule(post({ customerId, title: 'خدمة', frequency: 'monthly',
    startDate: today, subtotalHalalas: 10000, ...extra }));
  const trigger = (id: string) => runSchedule(post({}), { params: { id } });

  it('includes direct invoices and tax in the same customer limit', async () => {
    await limit(11000);
    await getTestDb().update(agencies).set({ isVatRegistered: true }).where(eq(agencies.id, agencyId));
    expect((await direct(10000)).status).toBe(400);
    await ok(direct(9000));
    expect((await invoice(await book(700))).status).toBe(400);
  });

  it('posts exactly one receivable for a manual recurring issue', async () => {
    const { id } = await ok(template());
    await ok(trigger(id));
    expect(find((await ok(trial(get()))).rows, '1120')?.balance).toBe(10000);
    expect((await trigger(id)).status).toBe(409);
    expect((await ok(profit(range()))).netIncome).toBe(10000);
  });

  it('does not advance an over-limit template on manual issue', async () => {
    await limit(8000);
    const { id } = await ok(template());
    expect((await trigger(id)).status).toBe(400);
    const [r] = await getTestDb().select().from(recurringInvoices).where(eq(recurringInvoices.id, id));
    expect(r).toMatchObject({ totalIssued: 0, nextIssueAt: today });
  });

  it('rejects inconsistent recurring totals and calculates omitted gross including VAT', async () => {
    await getTestDb().update(agencies).set({ isVatRegistered: true }).where(eq(agencies.id, agencyId));
    expect((await template({ vatHalalas: 1500, totalHalalas: 10000 })).status).toBe(422);
    const { id } = await ok(template({ vatHalalas: 1500 }));
    await ok(trigger(id));
    const tb = await ok(trial(get()));
    expect(tb.isBalanced).toBe(true);
    expect(find(tb.rows, '1120')?.balance).toBe(11500);
    expect(find(tb.rows, '2200')?.balance).toBe(1500);
  });

  it('does not advance an over-limit template in the scheduler', async () => {
    await limit(8000);
    const { id } = await ok(template());
    await generateDueRecurringInvoices(new Date(), agencyId);
    const [r] = await getTestDb().select().from(recurringInvoices).where(eq(recurringInvoices.id, id));
    expect(r).toMatchObject({ totalIssued: 0, nextIssueAt: today });
    expect(await getTestDb().select().from(invoices).where(eq(invoices.agencyId, agencyId))).toHaveLength(0);
  });

  it('manual and scheduled runs cannot post twice for the same due date', async () => {
    const { id } = await ok(template());
    await Promise.all([generateDueRecurringInvoices(new Date(), agencyId), trigger(id)]);
    const [r] = await getTestDb().select().from(recurringInvoices).where(eq(recurringInvoices.id, id));
    expect(r.totalIssued).toBe(1);
    expect(await getTestDb().select().from(invoices).where(eq(invoices.agencyId, agencyId))).toHaveLength(1);
    expect((await ok(sheet(get()))).totalAssets).toBe(10000);
  });

  it('rejects a manual entry labelled as an automatic closing journal', async () => {
    await account('1100', 'asset');
    await account('4100', 'revenue');
    const lines = [
      { accountCode: '1100', accountNameAr: 'نقدية', debitHalalas: 500, creditHalalas: 0 },
      { accountCode: '4100', accountNameAr: 'إيراد', debitHalalas: 0, creditHalalas: 500 },
    ];
    expect((await manual(post({ date: today, lines, source: 'closing' }))).status).toBe(400);
    expect((await manual(post({ date: '2025-02-29', lines }))).status).toBe(400);
    await ok(manual(post({ date: today, lines })));
    expect((await ok(profit(range()))).netIncome).toBe(500);
  });

  it('rejects manual and recurring postings into a locked month', async () => {
    const [year, month] = today.split('-').map(Number);
    await getTestDb().insert(accountingPeriods).values({ id: agencyId, agencyId, periodYear: year, periodMonth: month, isLocked: true });
    const { id } = await ok(template());
    expect((await trigger(id)).status).toBe(422);
    expect((await direct(500)).status).toBe(422);
    expect((await invoice(await book(500))).status).toBe(422);
    expect((await ok(trial(get()))).rows).toHaveLength(0);
  });

  it('supports VAT sales summaries above the 32-bit limit', async () => {
    await getTestDb().update(agencies).set({ isVatRegistered: true }).where(eq(agencies.id, agencyId));
    await ok(direct(1500000000));
    await ok(direct(1000000000));
    const report = await ok(vat(range()));
    expect(report.summary.outputVat).toBe(375000000);
    expect(report.reconciliation.reconciled).toBe(true);
  });
});
