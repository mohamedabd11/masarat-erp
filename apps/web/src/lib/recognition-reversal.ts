import { and, eq, inArray, ne } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import type { Tx } from './db';
import { GL } from './gl-accounts';
import type { OriginalJournalLine } from './refund-journal';
import { invoices, journalEntries, journalLines } from './schema';
import { isStrictIsoDate } from './report-dates';

function invalid(): never {
  throw new BusinessError('تعذر مطابقة قيد الإثبات والإشعارات السابقة. يلزم التحقق المحاسبي قبل العكس.', 409);
}

const deferred = GL.deferredRevenue.code;
const principal = GL.revenuePrincipal.code;
const vat = GL.vatPayable.code;

export type ReversalHistory = {
  cancelled: number;
  // Positive = debited by past reversals. Cost of sales is negative.
  reversed: Map<string, number>;
};

type LockedSale = {
  id: string;
  journalEntryId: string | null;
  revenueRecognizedAt: string | null;
  deferredUntil: string | null;
  totalHalalas: number;
  subtotalHalalas: number;
  vatHalalas: number;
  creditedHalalas: number;
  cancelledHalalas: number;
};

// Caller holds the original row lock. Counters describe the original immediately
// BEFORE this request. Read only posted adjustments, before inserting this note.
export async function reversalBasis(
  tx: Tx, agencyId: string, sale: LockedSale, lines: OriginalJournalLine[],
): Promise<{ originalLines: OriginalJournalLine[]; history: ReversalHistory }> {
  const { id, journalEntryId, revenueRecognizedAt: marker, deferredUntil } = sale;
  const history: ReversalHistory = { cancelled: sale.cancelledHalalas, reversed: new Map() };
  if (![sale.creditedHalalas, sale.cancelledHalalas].every(n => Number.isSafeInteger(n) && n >= 0)
      || sale.creditedHalalas > sale.cancelledHalalas) invalid();
  const initial = lines.filter(l => l.accountCode === deferred)
    .reduce((sum, l) => sum + l.creditHalalas - l.debitHalalas, 0);
  const checkRelease = !!(deferredUntil || marker || initial);
  // A missing legacy link and an explicit link to a draft are different cases.
  const checkOriginal = checkRelease || !!journalEntryId;
  // A lost link must not hide a posted source journal or previous notes.
  // Check the document even when only legacy fallback lines are available.
  const { totalHalalas: gross, subtotalHalalas: net, vatHalalas: tax } = sale;
  if (![gross, net, tax].every(n => Number.isSafeInteger(n) && n >= 0) ||
      net + tax !== gross || sale.cancelledHalalas > gross) invalid();
  if (checkOriginal) {
    // Match the sale itself, not just a balanced header. Principal costs may
    // increase both sides of the journal without increasing the customer's AR.
    const credit = (code: string) => lines.filter(l => l.accountCode === code)
      .reduce((sum, l) => sum + l.creditHalalas - l.debitHalalas, 0);
    if (initial > net ||
        credit(GL.receivable.code) !== -gross || credit(vat) !== tax ||
        lines.some(l => ![l.creditHalalas, l.debitHalalas].every(n => Number.isSafeInteger(n) && n >= 0)
          || (l.debitHalalas && l.creditHalalas)
          || (l.accountCode === GL.receivable.code && l.creditHalalas)
          || (l.accountCode === vat && l.debitHalalas))) invalid();
  }
  if (checkRelease && (!journalEntryId || !Number.isSafeInteger(initial) || initial <= 0 ||
      !deferredUntil || !isStrictIsoDate(deferredUntil) ||
      lines.some(l => (l.accountCode === deferred && l.debitHalalas) || l.accountCode === principal))) invalid();

  const notes = await tx.select({
    id: invoices.id, entry: invoices.journalEntryId, total: invoices.totalHalalas, net: invoices.subtotalHalalas, tax: invoices.vatHalalas,
  }).from(invoices).where(and(eq(invoices.agencyId, agencyId), eq(invoices.originalInvoiceId, id),
    eq(invoices.type, '381'), ne(invoices.status, 'cancelled')));
  if (notes.reduce((sum, n) => sum + n.total, 0) !== sale.creditedHalalas ||
      (history.cancelled > 0 && !notes.length)) invalid();

  const expected = new Map<string, string>();
  for (const n of notes) {
    if (![n.net, n.tax, n.total].every(x => Number.isSafeInteger(x) && x >= 0) ||
        n.net + n.tax !== n.total) invalid();
    if (!n.entry || expected.has(n.entry) || n.entry === journalEntryId) invalid();
    expected.set(n.entry, n.id);
  }
  const entries = await tx.select({
    id: journalEntries.id, source: journalEntries.source, doc: journalEntries.sourceId,
    date: journalEntries.date, debit: journalEntries.totalDebitHalalas, credit: journalEntries.totalCreditHalalas,
  }).from(journalEntries).where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true),
    inArray(journalEntries.source, ['invoice', 'receipt']),
    inArray(journalEntries.sourceId, [id, ...expected.values()])));
  const releases = entries.filter(e => e.doc === id && e.id !== journalEntryId);
  if (releases.length > (marker ? 1 : 0)) invalid();
  if (checkOriginal) {
    const original = entries.find(e => e.id === journalEntryId);
    if (!original || original.source !== 'invoice' || original.doc !== id ||
        !Number.isSafeInteger(original.debit) || original.debit !== original.credit ||
        original.debit !== lines.reduce((s, l) => s + l.debitHalalas, 0) ||
        original.credit !== lines.reduce((s, l) => s + l.creditHalalas, 0)) invalid();
  }
  const prior = entries.filter(e => e.doc !== id);
  if (prior.length !== notes.length || prior.some(e => expected.get(e.id) !== e.doc)) invalid();

  const ids = [...expected.keys(), ...releases.map(e => e.id)];
  const rows = ids.length ? await tx.select({
    entry: journalLines.entryId, code: journalLines.accountCode,
    dr: journalLines.debitHalalas, cr: journalLines.creditHalalas,
  }).from(journalLines).where(and(eq(journalLines.agencyId, agencyId), inArray(journalLines.entryId, ids))) : [];
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (![row.dr, row.cr].every(n => Number.isSafeInteger(n) && n >= 0) || (row.dr && row.cr)) invalid();
    const group = groups.get(row.entry) ?? [];
    group.push(row);
    groups.set(row.entry, group);
    if (expected.has(row.entry)) {
      if (checkRelease && row.code === deferred && row.cr) invalid();
      const value = (history.reversed.get(row.code) ?? 0) + row.dr - row.cr;
      if (!Number.isSafeInteger(value)) invalid();
      history.reversed.set(row.code, value);
    }
  }
  for (const e of [...prior, ...releases]) {
    const group = groups.get(e.id);
    if (!group || !Number.isSafeInteger(e.debit) || e.debit !== e.credit ||
        group.reduce((s, l) => s + l.dr, 0) !== e.debit ||
        group.reduce((s, l) => s + l.cr, 0) !== e.credit) invalid();
  }
  // Compare each note to the customer settlement, not total journal debit:
  // a cost reversal can increase both sides without changing the credit.
  const settlement = new Set<string>([GL.receivable.code, GL.customerDeposits.code, GL.bank.code, GL.cash.code]);
  for (const n of notes) {
    const group = groups.get(n.entry!)!;
    const customer = group.filter(l => settlement.has(l.code));
    if (customer.some(l => l.dr !== 0) || customer.reduce((sum, l) => sum + l.cr, 0) !== n.total) invalid();
    if (group.filter(l => l.code === vat).reduce((s, l) => s + l.dr - l.cr, 0) !== n.tax) invalid();
  }
  // 381 documents show net VAT after fee VAT. Restore the latter when
  // measuring the portion of the ORIGINAL tax already cancelled.
  const feeVat = history.cancelled - sale.creditedHalalas + (history.reversed.get(GL.cancellationFee.code) ?? 0);
  if (feeVat < 0 || !Number.isSafeInteger(feeVat)) invalid();
  history.reversed.set(vat, (history.reversed.get(vat) ?? 0) + feeVat);

  const before = history.reversed.get(deferred) ?? 0;
  if (before < 0 || before > initial) invalid();
  if (!marker) {
    if (initial && history.reversed.get(principal)) invalid();
    return { originalLines: lines, history };
  }
  if (!isStrictIsoDate(marker) || marker < deferredUntil!) invalid();
  // A zero-net claim sets the marker without posting a zero-value journal.
  // Require the earlier linked notes to exhaust 3201 exactly in that case.
  if (!releases.length) {
    if (before !== initial || history.reversed.get(principal)) invalid();
    return { originalLines: lines, history };
  }
  const release = releases[0]!;
  const pair = groups.get(release.id)!;
  const amount = initial - before;
  const after = history.reversed.get(principal) ?? 0;
  if (release.source !== 'invoice' ||
      release.date !== marker || amount <= 0 || after < 0 || after > amount ||
      pair.length !== 2 || release.debit !== amount ||
      !pair.some(l => l.code === deferred && l.dr === amount) ||
      !pair.some(l => l.code === principal && l.cr === amount)) invalid();

  // Both sides of recognition consume the same original principal allocation.
  history.reversed.set(principal, before + after);
  history.reversed.delete(deferred);
  return { history, originalLines: lines.map(line => line.accountCode === deferred
    ? { ...line, accountCode: principal, accountNameAr: GL.revenuePrincipal.ar,
      accountNameEn: GL.revenuePrincipal.en }
    : line) };
}
