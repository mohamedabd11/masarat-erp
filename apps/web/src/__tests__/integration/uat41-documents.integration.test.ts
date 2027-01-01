import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, quotes, supplierPayments, journalEntries, exchangeRates, auditLog, bankAccounts, invoices, payments, cheques, employees, salaryPayments } from '@/lib/schema';
import { GET as selectedQuote } from '@/app/api/quotes/[id]/route';
import { GET as selectedVoucher } from '@/app/api/supplier-payments/[id]/route';
import { GET as receipts } from '@/app/api/receipts/route';
import { GET as rates, POST as addRate } from '@/app/api/banking/rates/route';
import { PATCH as changeRate } from '@/app/api/banking/rates/[id]/route';
import { POST as revalue } from '@/app/api/accounting/fx-revaluation/route';
import { treasuryReferences } from '@/lib/treasury-references';
import { ApiAuthError } from '@/lib/api-auth';
let agencyId: string, foreign: string, role = 'owner', denied = 0;
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({ ...await load<typeof import('@/lib/api-auth')>(), verifyAuth: async () => {
  if (denied) throw new ApiAuthError('denied', denied);
  return { uid: 'synthetic-uat41', agencyId, role, permissions: null };
} }));
const read = (path: string) => new Request('http://localhost/api/' + path);
const post = (body: object) => new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) });
async function ok(response: Promise<Response>) { const res = await response, data = await res.json(); expect(res.status, JSON.stringify(data)).toBe(200); return data; }
const date = '2026-12-30';
const run = (extra = {}) => revalue(post({ revaluationDate: date, ...extra }));
async function foreignBalance() { await getTestDb().insert(bankAccounts).values({ id: agencyId, agencyId, nameAr: 'Synthetic FX', type: 'bank', currency: 'USD', fxBalanceMinor: 10000, currentBalanceHalalas: 35000 }); }
async function legacyRate(fields = {}) { const id = crypto.randomUUID(); await getTestDb().insert(exchangeRates).values({ id, agencyId, fromCurrency: 'USD', toCurrency: 'SAR', rate: 37500, effectiveDate: date, ...fields }); return id; }

describe.skipIf(SKIP_IF_NO_DB)('UAT-41 selected documents, availability and rate evidence', () => {
  beforeEach(async () => { agencyId = 'uat41-' + crypto.randomUUID(); foreign = agencyId + '-foreign'; role = 'owner'; denied = 0;
    await getTestDb().insert(agencies).values([{ id: agencyId, nameAr: 'Synthetic' }, { id: foreign, nameAr: 'Foreign' }]); });
  afterEach(async () => { await sql(`DELETE FROM agencies WHERE id IN ('${agencyId}','${foreign}')`); });
  afterAll(closeTestDb);
  it('selects exactly one quote, refuses foreign ids and redacts internal cost for booking staff', async () => {
    await getTestDb().insert(quotes).values([{ id: agencyId, agencyId, quoteNumber: 'QT-SELECTED', items: [{ serviceType: 'hotel', description: 'Selected', quantity: 1, unitPriceSAR: 100, costHalalas: 6000, supplierId: 'private' }] },
      { id: foreign, agencyId: foreign, quoteNumber: 'QT-FOREIGN', customerPhone: 'FOREIGN-PHONE' }]);
    const readQuote = (id: string) => selectedQuote(read('quotes/' + id), { params: { id } });
    expect((await ok(readQuote(agencyId))).quote.quoteNumber).toBe('QT-SELECTED');
    expect((await readQuote(foreign)).status).toBe(404);
    role = 'agent'; const staff = await ok(readQuote(agencyId));
    expect(JSON.stringify(staff)).not.toContain('costHalalas'); expect(JSON.stringify(staff)).not.toContain('supplierId');
    for (const status of [401, 403]) { denied = status; expect((await readQuote(agencyId)).status).toBe(status); }
  });
  it('returns the original expense voucher only inside the current agency and preserves refund direction', async () => {
    await getTestDb().insert(supplierPayments).values([
      { id: agencyId, agencyId, voucherNumber: 'PV-ORIGINAL', amountHalalas: 1234, method: 'cash', date, payeeName: 'Selected' },
      { id: agencyId + '-rev', agencyId, voucherNumber: 'PV-ORIGINAL-REV', amountHalalas: 1234, method: 'cash', date, isRefund: 'true', originalPaymentId: agencyId },
      { id: foreign, agencyId: foreign, voucherNumber: 'FOREIGN-VOUCHER', amountHalalas: 999, method: 'cash', date },
    ]);
    const result = await ok(selectedVoucher(read('supplier-payments/' + agencyId + '-rev'), { params: { id: agencyId + '-rev' } }));
    expect(result.payment).toMatchObject({ isRefund: 'true', amountHalalas: 1234 }); expect(result.originalPayment.voucherNumber).toBe('PV-ORIGINAL');
    await getTestDb().update(supplierPayments).set({ originalPaymentId: foreign }).where(eq(supplierPayments.id, agencyId + '-rev'));
    expect((await ok(selectedVoucher(read('supplier-payments/' + agencyId + '-rev'), { params: { id: agencyId + '-rev' } }))).originalPayment).toBeNull();
  });
  it('derives refundable availability from the current invoice and exposes no invoice snapshot in the register', async () => {
    await getTestDb().insert(invoices).values({ id: agencyId, agencyId, invoiceNumber: 'INV-SELECTED', type: '388', issueDate: date, status: 'credit_noted', totalHalalas: 1000, creditedHalalas: 1000, paidHalalas: 400 });
    await getTestDb().insert(payments).values({ id: agencyId, agencyId, voucherNumber: 'RCT-SELECTED', invoiceId: agencyId, amountHalalas: 1000, method: 'cash', date });
    const register = () => ok(receipts(read('receipts?view=register')));
    expect((await register()).vouchers[0]).toMatchObject({ refundableHalalas: 400 });
    await getTestDb().update(invoices).set({ paidHalalas: 0 }).where(eq(invoices.id, agencyId));
    const result = await register(); expect(result.vouchers[0].refundableHalalas).toBe(0); expect(result.vouchers[0]).not.toHaveProperty('invoiceSnapshot');
    expect(result.summary).toMatchObject({ collected: 1000, refunded: 0 });
  });
  it('resolves cheque return and payroll to commercial references and their own journal without leaking foreign documents', async () => {
    const journalId = crypto.randomUUID(), chequeId = crypto.randomUUID(), salaryId = crypto.randomUUID();
    await getTestDb().insert(journalEntries).values({ id: journalId, agencyId, entryNumber: 'JE-RETURN', date, totalDebitHalalas: 1234, totalCreditHalalas: 1234 });
    await getTestDb().insert(cheques).values({ id: chequeId, agencyId, chequeNumber: 'CH-123', payerName: 'Selected cheque party', type: 'incoming', amountHalalas: 1234 });
    await getTestDb().insert(employees).values({ id: agencyId, agencyId, employeeNumber: 'EMP-1', nameAr: 'Selected employee' });
    await getTestDb().insert(salaryPayments).values({ id: salaryId, agencyId, employeeId: agencyId, month: '2026-12', amountHalalas: 100, journalEntryId: journalId });
    await getTestDb().insert(cheques).values({ id: foreign, agencyId: foreign, chequeNumber: 'FOREIGN-SECRET', type: 'incoming', amountHalalas: 1234 });
    const movements = [{ id: 'return', sourceType: 'reversal', sourceId: journalId, reference: chequeId }, { id: 'salary', sourceType: 'salary_payment', sourceId: salaryId, reference: null }, { id: 'foreign', sourceType: 'cheque', sourceId: foreign, reference: null }];
    const owner = await treasuryReferences(agencyId, 'owner', null, movements);
    expect(owner.get('return')).toMatchObject({ documentNumber: 'CH-123', party: 'Selected cheque party', isReversal: true, journalNumber: 'JE-RETURN', journalPath: '/accounting?journal=' + journalId });
    expect(owner.get('salary')).toMatchObject({ documentNumber: 'JE-RETURN', party: 'Selected employee' }); expect(owner.get('foreign')?.documentNumber).toBeNull();
    const restricted = await treasuryReferences(agencyId, 'agent', [], movements); expect([...restricted.values()].every(row => !row.documentNumber && !row.documentPath && !row.journalPath && !row.party)).toBe(true);
  });
  it('keeps legacy sources unknown, records manual provenance, and does not infer a live provider', async () => {
    const id = await legacyRate();
    const stored = () => ok(rates(read('banking/rates?view=stored')));
    expect(await stored()).toMatchObject({ providerConnected: false, rates: [{ id, source: 'unrecorded', recordedAt: null }] });
    await ok(changeRate(post({ rate: 3.76, effectiveDate: date }), { params: { id } }));
    expect((await stored()).rates[0]).toMatchObject({ rate: 37600, effectiveDate: date, source: 'manual', recordedAt: expect.any(String) });
    await getTestDb().update(exchangeRates).set({ rate: 37700 }).where(eq(exchangeRates.id, id));
    expect((await stored()).rates[0].source).toBe('unrecorded');
    expect((await getTestDb().select().from(auditLog).where(eq(auditLog.agencyId, agencyId))).length).toBe(1);
  });
  it('requires explicit review of an earlier undocumented rate, then posts one balanced adjustment without repeating it', async () => {
    await foreignBalance(); const id = await legacyRate({ effectiveDate: '2026-12-29' });
    const preview = await ok(run({ dryRun: true })); expect(preview).toMatchObject({ rateReviewRequired: true, rateEvidence: [{ id, rate: 3.75, effectiveDate: '2026-12-29', source: 'unrecorded', dateStatus: 'previous-date' }] });
    expect((await run()).status).toBe(422);
    const posted = await ok(run({ acknowledgeRateDates: true, reviewedRates: preview.rateEvidence })); expect(posted.journalEntryIds).toHaveLength(1);
    expect((await ok(run({ acknowledgeRateDates: true }))).adjustments).toEqual([]);
    const journals = await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId)); expect(journals).toHaveLength(1); expect(journals[0].totalDebitHalalas).toBe(journals[0].totalCreditHalalas);
  });
  it('rejects a changed rate after preview and does not post using a future-only or partially missing rate', async () => {
    await foreignBalance(); const id = await legacyRate(); const preview = await ok(run({ dryRun: true }));
    await getTestDb().update(exchangeRates).set({ rate: 39000 }).where(eq(exchangeRates.id, id));
    expect((await run({ acknowledgeRateDates: true, reviewedRates: preview.rateEvidence })).status).toBe(409);
    await getTestDb().update(exchangeRates).set({ effectiveDate: '2026-12-31' }).where(eq(exchangeRates.id, id)); expect((await run({ dryRun: true })).status).toBe(422);
    await getTestDb().update(exchangeRates).set({ effectiveDate: date }).where(eq(exchangeRates.id, id));
    await getTestDb().insert(bankAccounts).values({ id: agencyId + '-eur', agencyId, nameAr: 'Missing currency', type: 'bank', currency: 'EUR', fxBalanceMinor: 100, currentBalanceHalalas: 100 });
    expect((await run({ acknowledgeRateDates: true })).status).toBe(422); expect(await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agencyId))).toEqual([]);
  });
  it('returns empty evidence rather than a freshness assertion when there are no foreign accounts', async () => {
    await ok(addRate(post({ fromCurrency: 'USD', rate: 3.75, effectiveDate: date })));
    expect(await ok(run({ dryRun: true }))).toMatchObject({ adjustments: [], rateEvidence: [], rateReviewRequired: false });
  });
});
