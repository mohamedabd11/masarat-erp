import { beforeEach, afterEach, afterAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, chartOfAccounts, journalEntries, journalLines } from '@/lib/schema';
import { GET as movement } from '@/app/api/reports/equity-movement/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
let agencyId: string, other: string;
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async original => ({ ...await original<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ uid: 'synthetic-equity', agencyId, role: 'owner' }),
}));
async function entry(dr: string, cr: string, amount: number, date: string, agency = agencyId, posted = true) {
  const id = crypto.randomUUID();
  await getTestDb().insert(journalEntries).values({ id, agencyId: agency, entryNumber: id, date, isPosted: posted, totalDebitHalalas: amount, totalCreditHalalas: amount });
  await getTestDb().insert(journalLines).values([{ id: id + 'd', agencyId: agency, entryId: id, accountCode: dr, debitHalalas: amount }, { id: id + 'c', agencyId: agency, entryId: id, accountCode: cr, creditHalalas: amount }]);
}
const request = (query = 'from=2026-01-01&to=2026-12-29') => new Request('http://localhost/api/reports/equity-movement?' + query);
async function report(query?: string) { const response = await movement(request(query)); const data = await response.json(); expect(response.status, JSON.stringify(data)).toBe(200); return data; }
describe.skipIf(SKIP_IF_NO_DB)('UAT-39 equity ledger bridge', () => {
  beforeEach(async () => {
    agencyId = 'uat39-' + crypto.randomUUID(); other = agencyId + '-foreign';
    await getTestDb().insert(agencies).values([{ id: agencyId, nameAr: 'Synthetic', subscriptionStatus: 'active' }, { id: other, nameAr: 'Foreign' }]);
    await getTestDb().insert(chartOfAccounts).values([
      { code: '1100', type: 'asset', openingBalanceHalalas: 1400 },
      { code: '3100', type: 'equity', openingBalanceHalalas: 1000 },
      { code: '3201', type: 'liability', openingBalanceHalalas: 400 },
      { code: '3200', type: 'equity', openingBalanceHalalas: 0 },
      { code: '3202', type: 'equity', openingBalanceHalalas: 0 },
      { code: '4100', type: 'revenue', openingBalanceHalalas: 0 },
      { code: '5100', type: 'expense', openingBalanceHalalas: 0 },
    ].map(row => ({ ...row, id: agencyId + row.code, agencyId, nameAr: row.code })));
  });
  afterEach(async () => { vi.restoreAllMocks(); await sql(`DELETE FROM agencies WHERE id IN ('${agencyId}','${other}')`); });
  afterAll(closeTestDb);
  it('reconciles comparative opening, movements and closing to financial position without classifying deferred revenue as equity', async () => {
    await entry('1100', '3100', 10000, '2025-06-01');
    await entry('1100', '4100', 2000, '2026-02-01'); await entry('5100', '1100', 500, '2026-04-01');
    await entry('3202', '1100', 300, '2026-05-01');
    await entry('1100', '4100', 999999, '2026-01-01', other);
    await entry('1100', '4100', 500000, '2026-02-01', agencyId, false);
    await entry('1100', '4100', 900000, '2027-01-01');
    const spy = vi.spyOn(Client.prototype, 'query'); const data = await report();
    expect(data.current.totals).toEqual({ opening: 11000, movement: 1200, closing: 12200 });
    expect(data.comparison.totals).toEqual({ opening: 1000, movement: 10000, closing: 11000 });
    expect(data.current.rows.find((row: { code: string }) => row.code === '3201')).toBeUndefined();
    expect(data.current.rows.find((row: { code: string }) => row.code === 'unclosed-result').closing).toBe(1500);
    expect(data.current).toMatchObject({ reconciled: true, difference: 0 });
    expect(data.statutoryPackageComplete).toBe(false);
    const statements = spy.mock.calls.map(([query]) => typeof query === 'string' ? query : (query as { text: string }).text);
    expect(statements.some(query => /^(insert|update|delete) /i.test(query))).toBe(false);
    const position = await (await sheet(new Request('http://localhost/api/reports/balance-sheet?asOf=2026-12-29'))).json();
    expect(position.totalEquity).toBe(data.current.totals.closing); expect(position.balanced).toBe(true);
  });
  it('carries closing transfers into retained earnings without counting profit twice', async () => {
    await entry('1100', '4100', 2000, '2026-02-01'); await entry('5100', '1100', 500, '2026-04-01');
    const id = crypto.randomUUID();
    await getTestDb().insert(journalEntries).values({ id, agencyId, entryNumber: id, date: '2026-12-28', source: 'closing', totalDebitHalalas: 2000, totalCreditHalalas: 2000 });
    await getTestDb().insert(journalLines).values([
      { id: id + 'r', agencyId, entryId: id, accountCode: '4100', debitHalalas: 2000 },
      { id: id + 'e', agencyId, entryId: id, accountCode: '5100', creditHalalas: 500 },
      { id: id + 'q', agencyId, entryId: id, accountCode: '3200', creditHalalas: 1500 },
    ]);
    const data = await report(); expect(data.current.totals).toEqual({ opening: 1000, movement: 1500, closing: 2500 });
    expect(data.current.rows.find((row: { code: string }) => row.code === 'unclosed-result').closing).toBe(0);
    expect(data.current.rows.find((row: { code: string }) => row.code === '3200').closing).toBe(1500);
  });
  it.each([0, -600, 600])('reconciles zero/profit/loss movement %i with opening equity', async result => {
    if (result > 0) await entry('1100', '4100', result, '2026-01-15');
    if (result < 0) await entry('5100', '1100', -result, '2026-01-15');
    const data = await report(); expect(data.current.totals).toEqual({ opening: 1000, movement: result, closing: 1000 + result });
    expect(data.current.reconciled).toBe(true);
  });
  it('clamps a leap-day comparative to a valid previous-year date', async () => {
    expect((await report('from=2024-02-29&to=2024-02-29')).comparisonPeriod).toEqual({ from: '2023-02-28', to: '2023-02-28' });
  });
  it.each(['from=2026-02-30&to=2026-12-29', 'from=2026-12-30&to=2026-01-01', 'compareFrom=invalid', 'compareFrom=2026-12-30&compareTo=2026-01-01'])('rejects invalid periods %s', async query => { expect((await movement(request(query))).status).toBe(400); });
});
