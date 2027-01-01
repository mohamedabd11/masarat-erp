import { POST as disburse } from '@/app/api/supplier-payments/create/route';
import { POST as reverseDisbursement } from '@/app/api/supplier-payments/reverse/route';
import { GET as sales } from '@/app/api/invoices/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
import { GET as profitLoss } from '@/app/api/reports/pl/route';
import { GET as voucherDetail } from '@/app/api/supplier-payments/[id]/route';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bookings, bookingLines, customers, invoices, suppliers, supplierPayments, chartOfAccounts,
  journalEntries, journalLines, payments, quotes, receiptVouchers } from '@/lib/schema';
import { POST as create } from '@/app/api/invoices/create/route';
import { PATCH as cancel } from '@/app/api/invoices/[id]/route';
import { POST as credit } from '@/app/api/invoices/credit-note/route';
import { POST as refund } from '@/app/api/refunds/process/route';
import { POST as refundCredit } from '@/app/api/invoices/[id]/refund-credit/route';
import { POST as receipt } from '@/app/api/receipts/create/route';
import { POST as apply } from '@/app/api/receipts/[id]/apply/route';
import { POST as reverse } from '@/app/api/receipts/[id]/reverse/route';
import { POST as pay } from '@/app/api/payments/record/route';
import { GET as customer } from '@/app/api/customers/[id]/route';
import { POST as createCustomer } from '@/app/api/customers/route';
import { GET as search } from '@/app/api/search/route';
import { GET as aging } from '@/app/api/reports/aging/route';
import { GET as supplierAging } from '@/app/api/reports/supplier-aging/route';
import { GET as supplierStatement } from '@/app/api/suppliers/[id]/statement/route';
import { GET as documentSettings, PATCH as saveSettings } from '@/app/api/settings/route';
import { PATCH as updateBooking } from '@/app/api/bookings/[id]/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async (load) => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async (request: Request) => request.headers.get('x-fixture-role') === 'agent'
    ? { uid: 'tester', agencyId, role: 'agent', permissions: ['customers'] }
    : request.headers.get('x-fixture-role') === 'bookings-agent'
    ? { uid: 'tester', agencyId, role: 'agent', permissions: ['bookings'] }
    : { uid: 'tester', agencyId, role: 'owner', permissions: null },
}));

let agencyId: string, customerId: string, bookingId: string, supplierId: string, invoiceId: string;
const ctx = (id: string) => ({ params: { id } });
const get = (suffix = '') => new Request('http://localhost/api' + suffix);
const post = (values: object, method = 'POST') => new Request('http://localhost/api', {
  method, body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), ...values }),
});
async function ok(pending: Promise<Response>) {
  const res = await pending;
  const data = await res.json();
  expect(res.status, JSON.stringify(data)).toBe(200);
  return data;
}
const ar = (suffix = '') => ok(aging(get(suffix)));
const ap = () => ok(supplierAging(get()));
const detail = () => ok(customer(get(), ctx(customerId)));
const note = (subtotalHalalas: number) => ok(credit(post({ originalInvoiceId: invoiceId, reason: 'تعديل', subtotalHalalas })));
const collect = (amountHalalas: number, linked = true) => ok(receipt(post({
  customerNameAr: 'عميل', amountHalalas, paymentMethod: 'cash', invoiceId: linked ? invoiceId : null,
})));
const undo = (id: string) => ok(reverse(post({ reason: 'تصحيح' }), ctx(id)));
const cancelSale = () => cancel(post({ action: 'cancel' }, 'PATCH'), ctx(invoiceId));

async function sale(mixed = false) {
  const db = getTestDb();
  const line = { agencyId, bookingId, serviceType: 'hotel', description: 'Room', vatCategory: 'O',
    vatRateBps: 0, revenueModel: 'principal', unitPriceExclVatHalalas: 10000, totalPriceExclVatHalalas: 10000 };
  await db.insert(bookingLines).values([
    { ...line, id: agencyId + '-a', supplierId, unitCostHalalas: 6000, totalCostHalalas: 6000 },
    { ...line, id: agencyId + '-b', supplierId: mixed ? null : supplierId, unitCostHalalas: 4000, totalCostHalalas: 4000 },
  ]);
  invoiceId = (await ok(create(post({ bookingId })))).invoiceId;
}

async function posted() {
  const { rows: [row] } = await sql(`
    SELECT coalesce(sum(debit_halalas-credit_halalas),0)::int AS net,
      coalesce(sum(debit_halalas-credit_halalas) FILTER (WHERE account_code='1120'),0)::int AS ar,
      coalesce(sum(credit_halalas-debit_halalas) FILTER (WHERE account_code='2000'),0)::int AS ap,
      coalesce(sum(credit_halalas-debit_halalas) FILTER (WHERE account_code='2300'),0)::int AS deposits,
      (SELECT balance_halalas::int FROM suppliers WHERE id='${supplierId}') AS supplier
    FROM journal_lines WHERE agency_id='${agencyId}'`);
  expect(row.net).toBe(0);
  return row;
}

describe.skipIf(SKIP_IF_NO_DB)('posted sales and control accounts', () => {
  beforeEach(async () => {
    agencyId = 'control-' + crypto.randomUUID();
    customerId = agencyId + '-c';
    supplierId = agencyId + '-s';
    bookingId = agencyId + '-bkg';
    const db = getTestDb();
    await db.insert(agencies).values({ id: agencyId, nameAr: 'اختبار' });
    await db.insert(customers).values({ id: customerId, agencyId, nameAr: 'عميل' });
    await db.insert(suppliers).values({ id: supplierId, agencyId, nameAr: 'مورد' });
    await db.insert(bookings).values({ id: bookingId, agencyId, customerId, bookingNumber: 'B1',
      serviceType: 'hotel', totalPriceHalalas: 20000, costPriceHalalas: 10000 });
  });
  afterEach(async () => {
    for (const table of ['idempotency_keys', 'audit_log', 'supplier_payments', 'payments', 'receipt_vouchers', 'invoices',
      'journal_lines', 'journal_entries', 'booking_lines', 'quotes', 'bookings', 'customers', 'suppliers', 'chart_of_accounts', 'agency_counters']) {
      await sql(`DELETE FROM ${table} WHERE agency_id = '${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id = '${agencyId}'`);
  });
  afterAll(closeTestDb);

  it('returns customer and invoice search hits according to the section grants', async () => {
    await sale();
    const [invoice] = await getTestDb().select({ number: invoices.invoiceNumber }).from(invoices).where(eq(invoices.id, invoiceId));
    const query = `http://localhost/api/search?q=${encodeURIComponent(invoice!.number)}`;
    expect((await ok(search(new Request(query)))).results).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: invoiceId, section: 'invoices' }),
    ]));
    const limited = { headers: { 'x-fixture-role': 'agent' } };
    expect((await ok(search(new Request(query, limited)))).results).toEqual([]);
    expect((await ok(search(new Request('http://localhost/api/search?q=عميل', limited)))).results).toEqual([
      expect.objectContaining({ id: customerId, section: 'customers' }),
    ]);
  });

  it('serializes customer creation for the same normalized contact details', async () => {
    const results = await Promise.all([
      createCustomer(post({ nameAr: 'مؤسسة اختبار', phone: '050 000 1111', email: 'Customer@Example.test' })),
      createCustomer(post({ nameAr: 'مؤسسة اختبار', phone: '050-000-1111', email: 'customer@example.test' })),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(await results.find(result => result.status === 409)!.json()).toMatchObject({ code: 'CUSTOMER_DUPLICATE' });
  });

  it('cancels an unpaid sale once and restores supplier and GL together', async () => {
    await sale();
    expect(await posted()).toMatchObject({ ar: 20000, ap: 10000, supplier: 10000 });
    const originals = await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId));
    const lines = await getTestDb().select().from(journalLines).where(eq(journalLines.agencyId, agencyId));
    const results = await Promise.all([cancelSale(), cancelSale()]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    const after = await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId));
    for (const original of originals) expect(after.find(entry => entry.id === original.id)).toEqual(original);
    const afterLines = await getTestDb().select().from(journalLines).where(eq(journalLines.agencyId, agencyId));
    for (const line of lines) expect(afterLines.find(item => item.id === line.id)).toEqual(line);
    expect(after.filter(entry => entry.source === 'invoice_cancel')).toHaveLength(originals.filter(entry => entry.source === 'invoice').length);
    expect(await posted()).toMatchObject({ ar: 0, ap: 0, supplier: 0 });
    expect((await ap()).reconciliation).toMatchObject({ reconciled: true, difference: 0 });
  });

  for (const operation of ['credit', 'refund'] as const) {
    it(operation + ' leaves unattributed costs separate from named suppliers', async () => {
      await sale(true);
      if (operation === 'credit') await note(10000);
      else {
        await collect(20000);
        await ok(refund(post({ bookingId, originalInvoiceId: invoiceId, reason: 'تعديل',
          refundAmountHalalas: 10000, cancellationFeeHalalas: 0 })));
      }
      expect(await posted()).toMatchObject({ ap: 5000, supplier: 3000 });
      expect((await ap()).reconciliation).toMatchObject({ difference: 2000, reconciled: false });
    });
  }

  it('does not age an unrelated supplier balance against a cancelled invoice', async () => {
    await sale();
    await ok(cancelSale());
    await getTestDb().update(suppliers).set({ balanceHalalas: 500 }).where(eq(suppliers.id, supplierId));
    expect((await ap()).totals).toMatchObject({ unallocated: 500, current: 0 });
  });

  it('reconciles the supplier statement to its subledger after a credit and a payment', async () => {
    await sale();
    await note(10000);
    await ok(disburse(post({ supplierId, expenseCategory: 'supplier', payeeName: 'مورد', paymentMethod: 'cash', amountHalalas: 2000 })));
    const statement = await ok(supplierStatement(get(), ctx(supplierId)));
    expect(statement).toMatchObject({
      supplier: { balanceHalalas: 3000 }, documentedHalalas: 3000, differenceHalalas: 0,
      rows: expect.arrayContaining([
        expect.objectContaining({ type: 'invoice', creditHalalas: 10000, debitHalalas: 5000 }),
        expect.objectContaining({ type: 'payment', creditHalalas: 0, debitHalalas: 2000 }),
      ]),
    });
  });

  it('includes overdue invoices in rollup and customer detail', async () => {
    await sale();
    await getTestDb().update(invoices).set({ status: 'overdue', dueDate: '2020-01-01' }).where(eq(invoices.id, invoiceId));
    expect((await ar()).summary.days91plus).toBe(20000);
    expect((await ar('?customerId=' + customerId)).summary.days91plus).toBe(20000);
  });

  it('separates unaged migration balances from dated invoices', async () => {
    const db = getTestDb();
    await db.update(customers).set({ openingBalanceHalalas: 700 }).where(eq(customers.id, customerId));
    expect((await ar()).reconciliation.difference).toBe(-700);
    await db.insert(chartOfAccounts).values({ id: agencyId + '-ar', agencyId, code: '1120',
      nameAr: 'ذمم', type: 'asset', openingBalanceHalalas: 700 });
    expect((await ar()).reconciliation).toMatchObject({ openingBalanceHalalas: 700, agingTotalOutstanding: 0,
      subledgerTotal: 700, glReceivableBalance: 700, reconciled: true });
    expect((await detail()).statement.outstanding).toBe(700);
  });

  it('adds net receipts to payments and removes reversed vouchers', async () => {
    await sale();
    await ok(pay(post({ invoiceId, paymentMethod: 'cash', amountHalalas: 2000 })));
    const { id } = await collect(3000);
    expect((await detail()).statement).toMatchObject({ totalPaid: 5000, outstanding: 15000 });
    await undo(id);
    expect((await detail()).statement).toMatchObject({ totalPaid: 2000, outstanding: 18000 });
    expect((await ar()).reconciliation.reconciled).toBe(true);
  });

  it('uses converted quote and invoice links in both statement entries and totals', async () => {
    const db = getTestDb();
    const otherCustomer = agencyId + '-other';
    const convertedInvoice = agencyId + '-converted';
    const mirrorEntryId = agencyId + '-mirror';
    const issueDate = '2024-01-10';
    await db.insert(customers).values({ id: otherCustomer, agencyId, nameAr: 'عميل' });
    await db.update(bookings).set({ customerId: null }).where(eq(bookings.id, bookingId));
    await db.insert(quotes).values({ id: agencyId + '-quote', agencyId, customerId, quoteNumber: 'Q1',
      status: 'converted', convertedToBookingId: bookingId });
    await db.insert(invoices).values([
      { id: convertedInvoice, agencyId, bookingId, issueDate, invoiceNumber: 'I1', totalHalalas: 10000, paidHalalas: 2000 },
      { id: agencyId + '-note', agencyId, originalInvoiceId: convertedInvoice, issueDate,
        invoiceNumber: 'C1', type: '381', totalHalalas: 1000 },
      { id: agencyId + '-other-invoice', agencyId, bookingId, customerId: otherCustomer, issueDate,
        invoiceNumber: 'D1', type: '383', totalHalalas: 5000 },
    ]);
    await db.insert(journalEntries).values({ id: mirrorEntryId, agencyId, entryNumber: 'J-MIRROR', date: issueDate,
      source: 'payment', isPosted: false, totalDebitHalalas: 0, totalCreditHalalas: 0 });
    await db.insert(receiptVouchers).values([
      { id: agencyId + '-applied', agencyId, invoiceId: convertedInvoice, voucherNumber: 'R1',
        amountHalalas: 2000, date: issueDate, method: 'cash' },
      { id: agencyId + '-deposit', agencyId, customerId, voucherNumber: 'R2',
        amountHalalas: 3000, date: issueDate, method: 'cash' },
      { id: agencyId + '-mirrored', agencyId, customerId, voucherNumber: 'R3', journalEntryId: mirrorEntryId,
        amountHalalas: 500, date: issueDate, method: 'cash' },
      { id: agencyId + '-walkin', agencyId, customerName: 'عميل', voucherNumber: 'R4',
        amountHalalas: 9000, date: issueDate, method: 'cash' },
    ]);
    await db.insert(payments).values({ id: agencyId + '-payment', agencyId, customerId,
      voucherNumber: 'R3', journalEntryId: mirrorEntryId, amountHalalas: 500, date: issueDate, method: 'cash' });

    const statement = await detail();
    expect(statement.statement).toMatchObject({ totalInvoiced: 9000, totalPaid: 5500,
      unappliedReceiptHalalas: 3000, netBalanceHalalas: 3500 });
    expect(statement.recentInvoices.map((row: { invoiceNumber: string }) => row.invoiceNumber).sort()).toEqual(['C1', 'I1']);
    expect(statement.recentReceipts.map((row: { voucherNumber: string }) => row.voucherNumber).sort()).toEqual(['R1', 'R2']);
    expect(statement.recentPayments).toHaveLength(1);
    expect(statement.statementTruncated).toBe(false);
  });

  it('reconciles deposits through application and reversal without name matching', async () => {
    await sale();
    const { id } = await collect(3000, false);
    expect((await detail()).statement.totalPaid).toBe(0);
    expect((await ar()).deposits).toMatchObject({ unappliedHalalas: 3000, glBalance: 3000, reconciled: true });
    await ok(apply(post({ invoiceId }), ctx(id)));
    expect((await detail()).statement.totalPaid).toBe(3000);
    expect((await ar()).deposits).toMatchObject({ unappliedHalalas: 0, glBalance: 0, reconciled: true });
    await undo(id);
    expect((await detail()).statement.totalPaid).toBe(0);
    await undo((await collect(4000, false)).id);
    expect((await ar()).deposits).toMatchObject({ unappliedHalalas: 0, glBalance: 0, reconciled: true });
  });

  it('tracks surplus from a paid credit and its release on reversal', async () => {
    await sale();
    const { id } = await collect(17000);
    await note(5000);
    expect(await posted()).toMatchObject({ ar: 0, deposits: 2000 });
    expect((await ar()).deposits).toMatchObject({ surplusHalalas: 2000, glBalance: 2000, reconciled: true });
    await undo(id);
    expect(await posted()).toMatchObject({ ar: 15000, deposits: 0 });
    expect((await ar()).deposits).toMatchObject({ surplusHalalas: 0, reconciled: true });
  });

  it('does not certify a historical allocation from present payment state', async () => {
    expect(await ar('?asOf=2020-01-01')).toMatchObject({
      historicalDetailAvailable: false, reconciliation: { reconciled: false, difference: null }, deposits: null,
    });
  });

  it('matches all three control accounts on the balance sheet', async () => {
    await sale();
    await collect(3000);
    await collect(900, false);
    const balance = await ok(sheet(get()));
    expect(balance.balanced).toBe(true);
    expect(balance.assets).toContainEqual(expect.objectContaining({ code: '1120', balance: 17000 }));
    for (const [code, amount] of [['2000', 10000], ['2300', 900]]) {
      expect(balance.liabilities).toContainEqual(expect.objectContaining({ code, balance: amount }));
    }
  });

  it('shows deposits without supporting receipts as a difference', async () => {
    await getTestDb().insert(chartOfAccounts).values({ id: agencyId + '-dep', agencyId, code: '2300',
      nameAr: 'ودائع', type: 'liability', openingBalanceHalalas: 750 });
    expect((await ar()).deposits).toMatchObject({ glBalance: 750, difference: 750, reconciled: false });
  });

  it('does not assign older obligations to the reversed part of a recent sale', async () => {
    await sale();
    await note(10000);
    await getTestDb().update(suppliers).set({ balanceHalalas: 7000 }).where(eq(suppliers.id, supplierId));
    expect((await ap()).totals).toMatchObject({ current: 5000, unallocated: 2000 });
  });

  it('does not attribute credit to lines excluded at issue', async () => {
    await getTestDb().insert(bookingLines).values({ id: agencyId + '-cancelled', agencyId, bookingId,
      supplierId: agencyId + '-unused', serviceType: 'hotel', description: 'Unused', totalCostHalalas: 10000, status: 'cancelled' });
    await sale();
    await note(10000);
    expect(await posted()).toMatchObject({ ap: 5000, supplier: 5000 });
  });

  it('reports negative balances as supplier recoverables separately', async () => {
    await getTestDb().update(suppliers).set({ balanceHalalas: -400 }).where(eq(suppliers.id, supplierId));
    expect((await ap()).reconciliation).toMatchObject({ supplierBalanceTotal: -400, recoverableHalalas: 400, difference: 400 });
    expect((await ok(supplierAging(get('?asOf=2020-01-01')))).reconciliation.difference).toBeNull();
  });

  it('explains unassigned posted invoice costs net of partial credits with document references', async () => {
    await sale(true);
    await note(10000);
    expect((await ap()).reconciliation).toMatchObject({ supplierBalanceTotal: 3000, apGlBalance: 5000,
      unassignedInvoiceCostHalalas: 2000, unexplainedDifference: 0,
      unassignedCostDocuments: [{ invoiceId, amountHalalas: 2000 }] });
    await note(10000);
    expect((await ap()).reconciliation).toMatchObject({ unassignedInvoiceCostHalalas: 0, unexplainedDifference: 0 });
  });

  it('explains unassigned costs even when there are no positive supplier balances', async () => {
    await sale(true);
    await getTestDb().update(bookingLines).set({ supplierId: null }).where(eq(bookingLines.agencyId, agencyId));
    await getTestDb().update(suppliers).set({ balanceHalalas: 0 }).where(eq(suppliers.id, supplierId));
    expect(await ap()).toMatchObject({ rows: [], reconciliation: { unassignedInvoiceCostHalalas: 10000,
      unexplainedDifference: 0, apGlBalance: 10000 } });
  });

  it('does not hide an unrelated supplier balance discrepancy as unassigned costs', async () => {
    await sale(true);
    await getTestDb().update(suppliers).set({ balanceHalalas: 6500 }).where(eq(suppliers.id, supplierId));
    expect((await ap()).reconciliation).toMatchObject({ unassignedInvoiceCostHalalas: 4000, unexplainedDifference: -500 });
  });

  it('persists a raster agency logo and returns it in document settings after reload', async () => {
    const logoUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
    await ok(saveSettings(post({ logoUrl }, 'PATCH')));
    expect(await ok(documentSettings(get('?view=document')))).toMatchObject({ agency: { logoUrl } });
    const bookingUser = new Request('http://localhost/api/settings?view=document', { headers: { 'x-fixture-role': 'bookings-agent' } });
    expect(await ok(documentSettings(bookingUser))).toMatchObject({ agency: { logoUrl } });
    expect((await documentSettings(new Request('http://localhost/api/settings', { headers: { 'x-fixture-role': 'bookings-agent' } }))).status).toBe(403);
    expect((await saveSettings(post({ logoUrl: 'data:image/svg+xml;base64,PHN2Zy8+' }, 'PATCH'))).status).toBe(400);
    expect(await ok(documentSettings(get('?view=document')))).toMatchObject({ agency: { logoUrl } });
  });

  it.each(['confirmed', 'completed'])('rejects direct cancellation of a %s invoiced booking without changing its ledger or balances', async status => {
    await sale(); await collect(20000); await note(5000);
    await getTestDb().update(bookings).set({ status }).where(eq(bookings.id, bookingId));
    const before = await posted();
    const result = await updateBooking(post({ status: 'cancelled', cancellationReason: 'اختبار رفض المسار المباشر' }, 'PATCH'), ctx(bookingId));
    expect(result.status).toBe(422);
    expect(await result.json()).toMatchObject({ code: 'BOOKING_INVOICED', error: expect.stringContaining('افتح الفاتورة') });
    expect(await posted()).toEqual(before);
    expect((await getTestDb().select().from(bookings).where(eq(bookings.id, bookingId)))[0].status).toBe(status);
  });

  it('bridges gross aging to net trade AP when a legacy voucher has no supplier', async () => {
    const db = getTestDb();
    const date = new Date().toISOString().slice(0, 10);
    const voucherId = agencyId + '-voucher';
    const entryId = agencyId + '-entry';
    await db.update(suppliers).set({ balanceHalalas: 143334 }).where(eq(suppliers.id, supplierId));
    await db.insert(chartOfAccounts).values({ id: agencyId + '-ap', agencyId, code: '2000',
      nameAr: 'ذمم', type: 'liability', openingBalanceHalalas: 143334 });
    await db.insert(journalEntries).values({ id: entryId, agencyId, entryNumber: 'J1', date, source: 'payment',
      sourceId: voucherId, totalDebitHalalas: 61400, totalCreditHalalas: 61400 });
    await db.insert(supplierPayments).values({ id: voucherId, agencyId, voucherNumber: 'PV1',
      amountHalalas: 61400, method: 'cash', date, journalEntryId: entryId });
    await db.insert(journalLines).values([
      { id: entryId + '-d', entryId, agencyId, accountCode: '2000', debitHalalas: 61400 },
      { id: entryId + '-c', entryId, agencyId, accountCode: '1100', creditHalalas: 61400 },
    ]);
    expect(await ap()).toMatchObject({ totals: { total: 143334, unallocated: 143334 }, reconciliation: {
      grossPayablesHalalas: 143334, supplierBalanceTotal: 143334, apGlBalance: 81934,
      difference: -61400, unlinkedVoucherNetHalalas: -61400, unexplainedDifference: 0,
    } });
    expect(await ok(supplierAging(get('?asOf=2020-01-01')))).toMatchObject({ rows: [], reconciliation: {
      apGlBalance: 143334, historicalSnapshotAvailable: false, difference: null,
    } });
  });

  it('includes the refund credit and net receipts in customer and invoice summaries', async () => {
    await sale();
    await collect(20000);
    await ok(refund(post({ bookingId, originalInvoiceId: invoiceId, reason: 'تعديل',
      refundAmountHalalas: 5000, cancellationFeeHalalas: 0 })));
    const statement = await detail();
    expect(statement.statement).toMatchObject({ totalInvoiced: 15000, totalPaid: 15000, outstanding: 0 });
    expect(statement.appliedReceipts).toHaveLength(1);
    expect((await ok(sales(get('?customerId=' + customerId)))).summary)
      .toMatchObject({ totalInvoiced: 15000, totalCollected: 15000 });
  });

  it.each([4000, 20000])('returns the refundable %i collected after issuing a full credit note', async paid => {
    await sale();
    await collect(paid);
    await note(20000);
    expect((await detail()).statement).toMatchObject({
      outstanding: 0, refundableCreditHalalas: paid, netBalanceHalalas: -paid,
    });
    expect(await posted()).toMatchObject({ ar: 0, deposits: paid });

    const data = { amountHalalas: paid, expectedCreditHalalas: paid, method: 'cash', reason: 'رد رصيد دائن',
      idempotencyKey: crypto.randomUUID() };
    const attempt = () => refundCredit(post(data), ctx(invoiceId));
    const refundResult = await ok(attempt());
    expect(refundResult).toMatchObject({ paidHalalas: 0, refundableCreditHalalas: 0 });
    expect(await ok(attempt())).toEqual(refundResult);
    const repeat = await refundCredit(post({ ...data, idempotencyKey: crypto.randomUUID() }), ctx(invoiceId));
    expect(repeat.status).toBe(409);

    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(invoice).toMatchObject({ paidHalalas: 0, creditedHalalas: 20000, status: 'credit_noted' });
    expect(await posted()).toMatchObject({ ar: 0, deposits: 0 });
    expect((await detail()).statement).toMatchObject({ totalPaid: 0, outstanding: 0,
      refundableCreditHalalas: 0, netBalanceHalalas: 0 });
    const { rows: [documents] } = await sql(`SELECT
      (SELECT count(*)::int FROM invoices WHERE original_invoice_id = '${invoiceId}') AS notes,
      (SELECT count(*)::int FROM receipt_vouchers WHERE invoice_id = '${invoiceId}' AND is_refund = 'true') AS refunds,
      (SELECT sum(credit_halalas - debit_halalas)::int FROM journal_lines WHERE agency_id='${agencyId}' AND account_code='1100') AS cash`);
    expect(documents).toMatchObject({ notes: 1, refunds: 1, cash: 0 });
  });

  it('derives the partial credit and VAT from the posted original and its mixed supplies', async () => {
    const db = getTestDb();
    await db.update(agencies).set({ isVatRegistered: true, vatRate: 15 }).where(eq(agencies.id, agencyId));
    const common = { agencyId, bookingId, serviceType: 'hotel', revenueModel: 'principal',
      unitPriceExclVatHalalas: 10000, totalPriceExclVatHalalas: 10000 };
    await db.insert(bookingLines).values([
      { ...common, id: agencyId+'-standard', description: 'Hotel', vatCategory: 'S', vatRateBps: 1500, vatHalalas: 1500 },
      { ...common, id: agencyId+'-outside', description: 'Outside scope', vatCategory: 'O', vatRateBps: 0, vatHalalas: 0 },
    ]);
    invoiceId = (await ok(create(post({ bookingId })))).invoiceId;
    const request = { originalInvoiceId: invoiceId, reason: 'تعديل جزئي', creditAmountHalalas: 10750, expectedCancelledHalalas: 0 };
    const result = await ok(credit(post(request)));
    const [document] = await db.select().from(invoices).where(eq(invoices.id, result.invoiceId));
    expect(document).toMatchObject({ type: '381', subtotalHalalas: 10000, vatHalalas: 750, totalHalalas: 10750 });
    expect(document?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ vatCategory: 'S', vatHalalas: 750 }),
      expect.objectContaining({ vatCategory: 'O', vatHalalas: 0 }),
    ]));
    expect(result.currentInvoice).toMatchObject({ creditedHalalas: 10750, cancelledHalalas: 10750 });
    expect((await credit(post(request))).status).toBe(409);
    expect((await detail()).statement).toMatchObject({ totalInvoiced: 10750, outstanding: 10750 });
  });

  it('posts a cash operating expense to P&L without moving supplier liabilities', async () => {
    const date = new Date().toISOString().slice(0, 10);
    const { id } = await ok(disburse(post({ payeeName: 'مصروف اختبار', expenseCategory: 'operational',
      paymentMethod: 'cash', amountHalalas: 1000 })));
    expect(await posted()).toMatchObject({ ap: 0, supplier: 0 });
    const { journal } = await ok(voucherDetail(get(), ctx(id)));
    expect(journal.lines).toMatchObject([
      { accountCode: '5400', debitHalalas: 1000, creditHalalas: 0 },
      { accountCode: '1100', debitHalalas: 0, creditHalalas: 1000 },
    ]);
    const report = await ok(profitLoss(get('/reports/pl?from='+date+'&to='+date)));
    expect(report).toMatchObject({ totalExpenses: 1000, netIncome: -1000 });
  });

  it('includes old refund credits with no customer ID through their original invoice', async () => {
    await sale();
    await getTestDb().insert(invoices).values({ id: agencyId + '-credit', agencyId, originalInvoiceId: invoiceId,
      type: '381', invoiceNumber: 'CN', subtotalHalalas: 300, totalHalalas: 300, issueDate: '2026-01-01' });
    expect((await detail()).statement.totalInvoiced).toBe(19700);
    expect((await ok(sales(get('?customerId=' + customerId)))).pagination.total).toBe(2);
  });

  it('keeps a second agency with an identically named customer out of the totals', async () => {
    await sale();
    await collect(1500);
    await collect(1000, false);
    const original = agencyId;
    agencyId = 'other-' + crypto.randomUUID();
    try {
      await getTestDb().insert(agencies).values({ id: agencyId, nameAr: 'اختبار' });
      await getTestDb().insert(customers).values({ id: agencyId + '-c', agencyId, nameAr: 'عميل' });
      expect((await customer(get(), ctx(customerId))).status).toBe(404);
      expect((await ok(customer(get(), ctx(agencyId + '-c')))).statement.totalPaid).toBe(0);
      expect((await ar()).deposits).toMatchObject({ glBalance: 0, unappliedHalalas: 0 });
      expect((await ar()).summary.totalOutstanding).toBe(0);
      expect((await ap()).reconciliation.apGlBalance).toBe(0);
    } finally {
      const other = agencyId;
      agencyId = original;
      await sql(`DELETE FROM customers WHERE agency_id = '${other}'`);
      await sql(`DELETE FROM agencies WHERE id = '${other}'`);
    }
  });

  const supplierPayment = () => ok(disburse(post({ supplierId, bookingId, payeeName: 'مورد',
    expenseCategory: 'supplier', paymentMethod: 'cash', amountHalalas: 3800,
    fxOriginalHalalas: 4000, foreignCurrency: 'USD', foreignAmountMinor: 1000 })));
  const reversePayment = (supplierPaymentId: string) => reverseDisbursement(post({ supplierPaymentId }));

  it('matches both FX journal headers to their lines and retains supplier references', async () => {
    await sale();
    const { id } = await supplierPayment();
    expect(await posted()).toMatchObject({ ap: 6000, supplier: 6000 });
    const reversal = await ok(reversePayment(id));
    expect(await posted()).toMatchObject({ ap: 10000, supplier: 10000 });
    const { rows } = await sql(`SELECT e.total_debit_halalas::int AS dr, e.total_credit_halalas::int AS cr,
      sum(l.debit_halalas)::int AS debits, sum(l.credit_halalas)::int AS credits
      FROM journal_entries e JOIN journal_lines l ON l.entry_id=e.id
      WHERE e.agency_id='${agencyId}' AND e.source='payment' GROUP BY e.id`);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toEqual({ dr: 4000, cr: 4000, debits: 4000, credits: 4000 });
    const [voucher] = await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.id, reversal.id));
    expect(voucher).toMatchObject({ supplierId, bookingId });
  });

  it('serializes two supplier payment reversals and restores AP once', async () => {
    await sale();
    const { id } = await supplierPayment();
    const results = await Promise.all([reversePayment(id), reversePayment(id)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(await posted()).toMatchObject({ ap: 10000, supplier: 10000 });
  });

  it('does not increase AP for a legacy non-AP reversal', async () => {
    const id = agencyId + '-rent';
    await getTestDb().insert(supplierPayments).values({ id, agencyId, supplierId, expenseCategory: 'rent',
      method: 'cash', amountHalalas: 500, date: '2026-01-01' });
    await ok(reversePayment(id));
    expect(await posted()).toMatchObject({ ap: 0, supplier: 0 });
  });
});
