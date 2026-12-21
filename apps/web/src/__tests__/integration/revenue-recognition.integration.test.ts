import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bookings, invoices, journalEntries, journalLines } from '@/lib/schema';
import { POST as recognize } from '@/app/api/invoices/recognize-revenue/route';
import { POST as credit } from '@/app/api/invoices/credit-note/route';

const agencyId = 'rev-' + crypto.randomUUID();
const other = agencyId + '-other';
const id = agencyId + '-sale';
const entryId = agencyId + '-je';
const day = new Date().toISOString().slice(0, 10);

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async (load) => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'fixture', agencyId, role: 'manager' }),
}));

function request(data: unknown) {
  return new Request('http://localhost/api/invoices/recognize-revenue', {
    method: 'POST', body: JSON.stringify(data),
  });
}
function post() { return recognize(request({ invoiceIds: [id] })); }
function note() {
  return credit(request({ originalInvoiceId: id, subtotalHalalas: 3000, reason: 'test', idempotencyKey: crypto.randomUUID() }));
}
async function balances() {
  const rows = (await sql(`SELECT account_code, sum(credit_halalas - debit_halalas)::int balance
    FROM journal_lines WHERE agency_id = '${agencyId}' GROUP BY account_code`)).rows;
  return Object.fromEntries(rows.map(row => [row.account_code, row.balance]));
}

describe.skipIf(SKIP_IF_NO_DB)('deferred invoice release and reversals', () => {
  beforeEach(async () => {
    const db = getTestDb();
    for (const key of [agencyId, other]) {
      await db.insert(agencies).values({ id: key, nameAr: 'اختبار' });
      await db.insert(bookings).values({ id: key, agencyId: key, bookingNumber: key, serviceType: 'package' });
    }
    await db.insert(journalEntries).values({
      id: entryId, agencyId, entryNumber: entryId, date: day, isPosted: true,
      source: 'invoice', sourceId: id, totalDebitHalalas: 10000, totalCreditHalalas: 10000,
    });
    await db.insert(journalLines).values([
      { id: id + 'd', entryId, agencyId, accountCode: '1120', accountNameAr: 'عملاء', debitHalalas: 10000 },
      { id: id + 'c', entryId, agencyId, accountCode: '3201', accountNameAr: 'مؤجل', creditHalalas: 10000 },
    ]);
    await db.insert(invoices).values({
      id, agencyId, bookingId: agencyId, invoiceNumber: id, type: '388', issueDate: day, deferredUntil: day,
      journalEntryId: entryId, subtotalHalalas: 10000, totalHalalas: 10000,
    });
  });
  afterEach(async () => {
    for (const table of ['audit_log', 'idempotency_keys', 'invoices', 'journal_lines', 'journal_entries', 'agency_counters', 'bookings']) {
      await sql(`DELETE FROM ${table} WHERE agency_id IN ('${agencyId}', '${other}')`);
    }
    await sql(`DELETE FROM agencies WHERE id IN ('${agencyId}', '${other}')`);
  });
  afterAll(closeTestDb);

  it('rejects a foreign booking and rolls back the claim', async () => {
    await getTestDb().update(invoices).set({ bookingId: other }).where(eq(invoices.id, id));
    expect((await post()).status).toBe(409);
    const [row] = await getTestDb().select().from(invoices).where(eq(invoices.id, id));
    expect(row?.revenueRecognizedAt).toBeNull();
    expect(await balances()).toEqual({ '1120': -10000, '3201': 10000 });
  });

  it('does not broaden an empty or invalid selection to all invoices', async () => {
    for (const data of [{ invoiceIds: [] }, { invoiceIds: 'all' }, null, { ids: [id] }]) {
      expect((await recognize(request(data))).status).toBe(400);
    }
    expect((await (await recognize(request({}))).json()).recognized).toBe(1);
  });

  for (const timing of ['before', 'after', 'concurrent']) {
    it('applies a credit ' + timing + ' and recognizes the net balance exactly once', async () => {
      if (timing === 'before') expect((await note()).status).toBe(200);
      const results = await Promise.all([post(), post(), ...(timing === 'concurrent' ? [note()] : [])]);
      for (const response of results) expect(response.status).toBe(200);
      if (timing === 'after') expect((await note()).status).toBe(200);
      expect((await (await post()).json()).recognized).toBe(0);
      expect(await balances()).toEqual({ '1120': -7000, '3201': 0, '4100': 7000 });
    });
  }
});
