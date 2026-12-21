import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, customers, invoices, journalEntries, journalLines } from '@/lib/schema';
import { POST as credit } from '@/app/api/invoices/credit-note/route';
import { POST as debit } from '@/app/api/invoices/debit-note/route';
import { PATCH as cancel } from '@/app/api/invoices/[id]/route';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'note-user', agencyId, role: 'manager' }),
}));

const agencyId = 'notes-' + crypto.randomUUID();
const originalInvoiceId = agencyId + '-invoice';
const entryId = agencyId + '-sale';
const line = (unitPriceHalalas: number, quantity = 1) => ({ descriptionAr: 'خدمة', quantity, unitPriceHalalas });

function post(kind: 'debit' | 'credit', key: string | undefined, amount: number, extra = {}) {
  const values = kind === 'credit' ? { subtotalHalalas: amount } : { lines: [line(amount)] };
  return (kind === 'credit' ? credit : debit)(new Request('http://localhost/api/invoices/' + kind + '-note', {
    method: 'POST',
    body: JSON.stringify({ originalInvoiceId, reason: 'تعديل', idempotencyKey: key, ...values, ...extra }),
  }));
}

function cancelInvoice(id: string) {
  return cancel(new Request('http://localhost/api/invoices/' + id, {
    method: 'PATCH', body: JSON.stringify({ action: 'cancel' }),
  }), { params: { id } });
}

async function ledger() {
  const { rows } = await sql(`
    SELECT (SELECT count(*)::int FROM invoices WHERE agency_id = '${agencyId}' AND id <> '${originalInvoiceId}') AS notes,
           (SELECT count(*)::int FROM journal_entries WHERE agency_id = '${agencyId}' AND id <> '${entryId}') AS entries,
           (SELECT count(*)::int FROM audit_log WHERE agency_id = '${agencyId}' AND action = 'create') AS audits,
           coalesce(sum(debit_halalas), 0)::int AS dr, coalesce(sum(credit_halalas), 0)::int AS cr
      FROM journal_lines WHERE agency_id = '${agencyId}' AND entry_id <> '${entryId}'`);
  return rows[0];
}

describe.skipIf(SKIP_IF_NO_DB)('invoice note handlers on PostgreSQL', () => {
  beforeEach(async () => {
    const db = getTestDb();
    await db.insert(agencies).values({ id: agencyId, nameAr: 'وكالة اختبار الإشعارات' });
    await db.insert(journalEntries).values({
      id: entryId, agencyId, entryNumber: 'SALE', date: '2026-01-01', source: 'invoice', sourceId: originalInvoiceId,
      totalDebitHalalas: 10_000, totalCreditHalalas: 10_000,
    });
    await db.insert(journalLines).values([
      { id: entryId + '-dr', agencyId, entryId, accountCode: '1120', debitHalalas: 10_000 },
      { id: entryId + '-cr', agencyId, entryId, accountCode: '4100', creditHalalas: 10_000 },
    ]);
    await db.insert(invoices).values({
      id: originalInvoiceId, agencyId, invoiceNumber: 'INV1', issueDate: '2026-01-01', type: '388',
      subtotalHalalas: 10_000, totalHalalas: 10_000, journalEntryId: entryId,
    });
  });
  afterEach(async () => {
    for (const table of ['audit_log', 'idempotency_keys', 'invoices', 'journal_lines', 'journal_entries', 'agency_counters']) {
      await sql(`DELETE FROM ${table} WHERE agency_id = '${agencyId}'`);
    }
    await sql(`DELETE FROM agencies WHERE id = '${agencyId}'`);
  });
  afterAll(closeTestDb);

  for (const kind of ['credit', 'debit'] as const) {
    it(kind + ' rejects a missing or blank operation key', async () => {
      for (const key of [undefined, '   ']) expect((await post(kind, key, 500)).status).toBe(400);
      expect((await ledger()).notes).toBe(0);
    });

    it(kind + ' replays concurrent retries once, including the audit record', async () => {
      const results = await Promise.all([post(kind, 'one', 2_000), post(kind, 'one', 2_000)]);
      expect(results.map(r => r.status)).toEqual([200, 200]);
      const first = await results[0]!.json();
      expect(await results[1]!.json()).toEqual(first);
      expect(await (await post(kind, 'one', 2_000)).json()).toEqual(first);
      expect(await ledger()).toEqual({ notes: 1, entries: 1, audits: 1, dr: 2_000, cr: 2_000 });
    });

    it(kind + ' rejects a different amount with the same key', async () => {
      expect((await post(kind, 'key', 1_000)).status).toBe(200);
      expect((await post(kind, 'key', 2_000)).status).toBe(409);
      expect(await ledger()).toEqual({ notes: 1, entries: 1, audits: 1, dr: 1_000, cr: 1_000 });
    });

    it(kind + ' prevents concurrent over-issue and accepts the exact remainder', async () => {
      const results = await Promise.all([post(kind, 'one', 6_000), post(kind, 'two', 6_000)]);
      expect(results.map(r => r.status).sort()).toEqual([200, 422]);
      expect(await ledger()).toEqual({ notes: 1, entries: 1, audits: 1, dr: 6_000, cr: 6_000 });
      expect((await post(kind, 'three', 4_000)).status).toBe(200);
      expect(await ledger()).toEqual({ notes: 2, entries: 2, audits: 2, dr: 10_000, cr: 10_000 });
      const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, originalInvoiceId));
      expect(invoice).toMatchObject(kind === 'credit'
        ? { creditedHalalas: 10_000, cancelledHalalas: 10_000, status: 'credit_noted' }
        : { creditedHalalas: 0, cancelledHalalas: 0, status: 'issued' });
    });

    it(kind + ' blocks cancellation of the original while the note is active', async () => {
      expect((await post(kind, 'note', 3_000)).status).toBe(200);
      expect((await cancelInvoice(originalInvoiceId)).status).toBe(409);
      expect(await ledger()).toEqual({ notes: 1, entries: 1, audits: 1, dr: 3_000, cr: 3_000 });
    });
  }

  it('rolls back a credit reservation and its key when the original VAT does not match', async () => {
    const invalid = await post('credit', 'retry', 1_000, { vatHalalas: 100 });
    expect(invalid.status).toBe(422);
    expect(await ledger()).toEqual({ notes: 0, entries: 0, audits: 0, dr: 0, cr: 0 });
    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, originalInvoiceId));
    expect(invoice).toMatchObject({ creditedHalalas: 0, cancelledHalalas: 0, status: 'issued' });
    expect((await post('credit', 'retry', 10_000)).status).toBe(200);
  });

  it('releases only a cancelled debit and keeps its old key bound to the cancelled document', async () => {
    const first = await (await post('debit', 'first', 8_000)).json();
    expect((await cancelInvoice(first.invoiceId)).status).toBe(200);
    expect(await (await post('debit', 'first', 8_000)).json()).toEqual(first);
    expect((await post('debit', 'replacement', 10_000)).status).toBe(200);
    expect(await ledger()).toEqual({ notes: 2, entries: 3, audits: 2, dr: 26_000, cr: 26_000 });
  });

  it('allows either cancellation or debit issuance to win, never both', async () => {
    const [note, cancellation] = await Promise.all([post('debit', 'race', 3_000), cancelInvoice(originalInvoiceId)]);
    expect([[200, 409], [422, 200]]).toContainEqual([note.status, cancellation.status]);
    expect(await ledger()).toEqual(note.ok
      ? { notes: 1, entries: 1, audits: 1, dr: 3_000, cr: 3_000 }
      : { notes: 0, entries: 1, audits: 0, dr: 10_000, cr: 10_000 });
  });

  it('rejects a wrong customer, a blank reference and a missing original', async () => {
    for (const kind of ['credit', 'debit'] as const) {
      expect((await post(kind, 'a', 100, { customerId: 'wrong' })).status).toBe(422);
      expect((await post(kind, 'b', 100, { originalInvoiceId: '' })).status).toBe(400);
      expect((await post(kind, 'c', 100, { originalInvoiceId: 'missing' })).status).toBe(404);
    }
    expect((await ledger()).entries).toBe(0);
  });

  it('does not substitute legacy accounts when a posted sale has lost its link', async () => {
    await getTestDb().update(invoices).set({ paidHalalas: 8_000, status: 'partial', journalEntryId: null })
      .where(eq(invoices.id, originalInvoiceId));
    expect((await post('credit', 'lost-link', 5_000)).status).toBe(409);
    expect(await ledger()).toEqual({ notes: 0, entries: 0, audits: 0, dr: 0, cr: 0 });
  });

  it('routes credit above the open receivable to deposits even without a legacy journal', async () => {
    const legacy = agencyId + '-legacy';
    await getTestDb().insert(invoices).values({
      id: legacy, agencyId, invoiceNumber: 'LEGACY', issueDate: '2026-01-01',
      subtotalHalalas: 10_000, totalHalalas: 10_000, paidHalalas: 8_000, status: 'partial',
    });
    expect((await post('credit', 'legacy', 5_000, { originalInvoiceId: legacy })).status).toBe(200);
    const { rows } = await sql(`
      SELECT account_code, credit_halalas::int AS amount FROM journal_lines
      WHERE agency_id = '${agencyId}' AND entry_id <> '${entryId}' AND credit_halalas > 0 ORDER BY account_code`);
    expect(rows).toEqual([{ account_code: '1120', amount: 2_000 }, { account_code: '2300', amount: 3_000 }]);
  });

  it('keeps standalone notes scoped to their agency and keys separate by operation', async () => {
    const other = agencyId + '-other';
    const db = getTestDb();
    await db.insert(agencies).values({ id: other, nameAr: 'وكالة أخرى' });
    try {
      await db.insert(customers).values({ id: other, agencyId: other, nameAr: 'عميل آخر' });
      await db.insert(invoices).values({
        id: other, agencyId: other, invoiceNumber: 'INV1', issueDate: '2026-01-01',
        subtotalHalalas: 10_000, totalHalalas: 10_000,
      });
      for (const kind of ['credit', 'debit'] as const) {
        expect((await post(kind, 'cross', 100, { originalInvoiceId: other })).status).toBe(404);
        expect((await post(kind, 'unlinked', 100, { originalInvoiceId: null, customerId: other })).status).toBe(404);
        expect((await post(kind, 'same', 100, { originalInvoiceId: null })).status).toBe(200);
      }
      expect(await ledger()).toEqual({ notes: 2, entries: 2, audits: 2, dr: 200, cr: 200 });
    } finally {
      await sql(`DELETE FROM invoices WHERE agency_id = '${agencyId}' OR agency_id = '${other}'`);
      await sql(`DELETE FROM customers WHERE agency_id = '${other}'`);
      await sql(`DELETE FROM agencies WHERE id = '${other}'`);
    }
  });

  it('does not cancel a credit note without restoring its original invoice', async () => {
    const { invoiceId } = await (await post('credit', 'credit', 2_000)).json();
    expect((await cancelInvoice(invoiceId)).status).toBe(409);
    expect((await ledger()).entries).toBe(1);
  });

  it('rejects a debit on another note or on a closed original', async () => {
    const { invoiceId } = await (await post('credit', 'credit', 10_000)).json();
    expect((await post('debit', 'other', 500, { originalInvoiceId: invoiceId })).status).toBe(422);
    expect((await post('debit', 'closed', 500)).status).toBe(422);
    expect((await ledger()).entries).toBe(1);
  });

  it('rejects invalid quantities, fractional halalas and unsafe debit totals', async () => {
    for (const item of [line(100, -2), line(100, 1.5), line(0.5), line(Number.MAX_SAFE_INTEGER, 2)]) {
      expect((await post('debit', 'bad', 0, { lines: [item] })).status).toBe(400);
    }
    expect((await ledger()).entries).toBe(0);
  });

  it('counts VAT towards the debit limit and does not assign negative VAT to a final item', async () => {
    await getTestDb().update(invoices).set({ subtotalHalalas: 10_000, vatHalalas: 1_500, totalHalalas: 11_500 })
      .where(eq(invoices.id, originalInvoiceId));
    const res = await post('debit', 'vat', 0, { lines: [line(4), line(4), line(4), line(1)] });
    expect(res.status).toBe(200);
    const { invoiceId } = await res.json();
    const [note] = await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(note).toMatchObject({ vatHalalas: 2, totalHalalas: 15 });
    const items = note!.items as { vatHalalas: number }[];
    expect(items.every(i => i.vatHalalas >= 0)).toBe(true);
    expect(items.reduce((s, i) => s + i.vatHalalas, 0)).toBe(2);
    expect((await post('debit', 'over', 9_988)).status).toBe(422);
    expect((await post('debit', 'rest', 9_987)).status).toBe(200);
    expect(await ledger()).toEqual({ notes: 2, entries: 2, audits: 2, dr: 11_500, cr: 11_500 });
  });
});
