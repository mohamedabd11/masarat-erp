import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, users, chartOfAccounts, agencyFeatures, journalEntries, journalLines } from '@/lib/schema';
import { DEFAULT_COA } from '@/lib/default-coa';
import { POST as sync } from '@/app/api/auth/sync/route';
import { GET as settings } from '@/app/api/settings/route';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp: () => {} }));
let agency: string, foreign: string, uid: string, role: string, currentAgency: string, currentRole: string, disabled: boolean, unavailable: boolean;
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({
  verifyIdToken: async (token: string) => { if (token !== 'fixture') throw Error('invalid'); return { uid, agencyId: agency, role, name: 'Synthetic', name_ar: 'Synthetic', email: 'synthetic@example.invalid' }; },
  getUser: async () => { if (unavailable) throw { code: 'auth/internal-error' }; return { uid, disabled, email: 'synthetic@example.invalid', displayName: 'Synthetic', customClaims: { agencyId: currentAgency, role: currentRole } }; },
}) }));
const request = (path = '/api/auth/sync', method = 'POST', token = 'fixture') => new Request('http://localhost' + path, { method, headers: token ? { Authorization: 'Bearer ' + token } : {} });
const context = () => settings(request('/api/settings?view=context', 'GET'));
async function seedUser() { await getTestDb().insert(users).values({ id: uid, agencyId: agency, email: 'synthetic@example.invalid', nameAr: 'Synthetic', nameEn: 'Synthetic', role: 'staff', permissions: '["invoices"]' }); }
async function seedAccounts() { await getTestDb().insert(chartOfAccounts).values(DEFAULT_COA.map(a => ({ id: agency + '-' + a.code, agencyId: agency, code: a.code, nameAr: a.nameAr, nameEn: a.nameEn, type: a.type, isSystem: true }))); }
async function snapshot() {
  const db = getTestDb();
  return { users: await db.select().from(users).where(eq(users.agencyId, agency)), accounts: await db.select().from(chartOfAccounts).where(eq(chartOfAccounts.agencyId, agency)).orderBy(chartOfAccounts.code), entries: await db.select().from(journalEntries).where(eq(journalEntries.agencyId, agency)), lines: await db.select().from(journalLines).where(eq(journalLines.agencyId, agency)) };
}
describe.skipIf(SKIP_IF_NO_DB)('UAT-38 request-local context and atomic bootstrap', () => {
 beforeEach(async () => { agency = 'uat38-' + crypto.randomUUID(); foreign = agency + '-foreign'; uid = agency + '-user'; role = currentRole = 'owner'; currentAgency = agency; disabled = unavailable = false; await getTestDb().insert(agencies).values([{ id: agency, nameAr: 'Synthetic', plan: 'active', subscriptionStatus: 'active', subscriptionEndDate: new Date('2099-01-01'), smtpPassword: 'never-return-this' }, { id: foreign, nameAr: 'Foreign' }]); });
 afterEach(async () => { vi.restoreAllMocks(); await sql(`DELETE FROM agencies WHERE id IN ('${agency}','${foreign}')`); });
 afterAll(closeTestDb);
 it('reuses exactly the three authenticated tenant reads without broad agency secrets or extra feature transactions', async () => {
  await seedUser(); await getTestDb().insert(agencyFeatures).values([{ id: agency, agencyId: agency, featureKey: 'reports', overrideType: 'revoke', enabledBy: 'synthetic-admin@example.invalid' }, { id: foreign, agencyId: foreign, featureKey: 'invoices', overrideType: 'revoke', enabledBy: 'synthetic-admin@example.invalid' }]);
  const spy = vi.spyOn(Client.prototype, 'query'); const response = await context(); expect(response.status).toBe(200); const data = await response.json();
  expect(data.overrides).toEqual([{ featureKey: 'reports', overrideType: 'revoke' }]); expect(data.user.role).toBe('owner'); expect(data.agency.nameAr).toBe('Synthetic'); expect(JSON.stringify(data)).not.toContain('never-return-this'); expect(data.agency.smtpPassword).toBeUndefined();
  const selects = spy.mock.calls.map(([q]) => typeof q === 'string' ? q : (q as { text?: string }).text ?? '').filter(t => /^select /i.test(t)); expect(selects).toHaveLength(3); expect(selects.some(t => /smtp_password/.test(t))).toBe(false);
 });
 it('rejects missing users, disabled users and suspended agencies rather than exposing the request projection', async () => {
  expect((await context()).status).toBe(403); await seedUser(); await getTestDb().update(users).set({ isActive: false }).where(eq(users.id, uid)); expect((await context()).status).toBe(403);
  await getTestDb().update(users).set({ isActive: true }).where(eq(users.id, uid)); await getTestDb().update(agencies).set({ subscriptionStatus: 'suspended' }).where(eq(agencies.id, agency)); const response = await context(); expect(response.status).toBe(403); expect(Object.keys(await response.json())).toEqual(['error']);
 });
 it('observes permission revocation and subscription stop/resume using the same token without altering stored subscription dates or limits', async () => {
  await seedUser(); const before = (await getTestDb().select().from(agencies).where(eq(agencies.id, agency)))[0]!;
  expect((await context()).status).toBe(200); await getTestDb().insert(agencyFeatures).values({ id: agency, agencyId: agency, featureKey: 'invoices', overrideType: 'revoke', enabledBy: 'synthetic-admin@example.invalid' }); expect((await (await context()).json()).overrides).toContainEqual({ featureKey: 'invoices', overrideType: 'revoke' });
  await getTestDb().update(agencies).set({ subscriptionStatus: 'suspended' }).where(eq(agencies.id, agency)); expect((await context()).status).toBe(403); expect((await sync(request())).status).toBe(403);
  await getTestDb().update(agencies).set({ subscriptionStatus: 'active' }).where(eq(agencies.id, agency)); expect((await context()).status).toBe(200); const after = (await getTestDb().select().from(agencies).where(eq(agencies.id, agency)))[0]!; expect(after).toEqual(before);
 });
 it('does not write profiles, roles or existing chart rows on an unchanged successful sync', async () => {
  await seedUser(); await seedAccounts(); await getTestDb().update(chartOfAccounts).set({ nameAr: 'Existing custom label', openingBalanceHalalas: 2222 }).where(eq(chartOfAccounts.id, agency + '-1120'));
  await getTestDb().insert(journalEntries).values({ id: agency + '-entry', agencyId: agency, entryNumber: 'JE-SYNTHETIC-38', date: '2026-12-29', totalDebitHalalas: 400, totalCreditHalalas: 400 });
  await getTestDb().insert(journalLines).values([{ id: agency + '-debit', entryId: agency + '-entry', agencyId: agency, accountCode: '1100', debitHalalas: 400 }, { id: agency + '-credit', entryId: agency + '-entry', agencyId: agency, accountCode: '3100', creditHalalas: 400 }]);
  const before = await snapshot(); const spy = vi.spyOn(Client.prototype, 'query'); const response = await sync(request()); expect(response.status).toBe(200); const data = await response.json(); expect(data).toMatchObject({ synced: true, agencyCreated: false, userCreated: false }); expect(data.user.role).toBe('staff');
  const writes = spy.mock.calls.map(([q]) => typeof q === 'string' ? q : (q as { text?: string }).text ?? '').filter(t => /^(insert|update|delete) /i.test(t)); expect(writes).toHaveLength(0); expect(await snapshot()).toEqual(before);
 });
 it('backfills only missing system codes and leaves existing names, balances and permissions untouched', async () => {
  await seedUser(); await seedAccounts(); await getTestDb().delete(chartOfAccounts).where(eq(chartOfAccounts.id, agency + '-1230')); const beforeUser = (await snapshot()).users;
  const response = await sync(request()); expect(response.status).toBe(200); const after = await snapshot(); expect(after.accounts).toHaveLength(DEFAULT_COA.length); expect(after.users).toEqual(beforeUser); expect(after.accounts.find(a => a.code === '1230')).toBeTruthy();
 });
 it.each(['disabled', 'wrong-agency', 'stale-role', 'identity-unavailable'])('fails closed on %s before any bootstrap or profile write', async kind => {
  await seedUser(); await seedAccounts(); const before = await snapshot();
  if (kind === 'disabled') disabled = true; if (kind === 'wrong-agency') currentAgency = foreign; if (kind === 'stale-role') currentRole = 'agent'; if (kind === 'identity-unavailable') unavailable = true;
  const response = await sync(request()); expect(response.status).toBe(kind === 'identity-unavailable' ? 503 : 403); expect(await snapshot()).toEqual(before);
 });
 it('cannot reactivate a disabled database user or migrate a user from another agency', async () => {
  await seedUser(); await getTestDb().update(users).set({ isActive: false }).where(eq(users.id, uid)); expect((await sync(request())).status).toBe(403);
  await getTestDb().update(users).set({ isActive: true, agencyId: foreign }).where(eq(users.id, uid)); expect((await sync(request())).status).toBe(403); expect((await getTestDb().select().from(users).where(eq(users.id, uid)))[0]!.agencyId).toBe(foreign);
 });
 it('creates a missing legacy owner and complete chart atomically under concurrent retries', async () => {
  await getTestDb().delete(agencies).where(eq(agencies.id, agency)); const responses = await Promise.all([sync(request()), sync(request()), sync(request())]);
  expect(responses.map(r => r.status)).toEqual([200,200,200]); expect((await getTestDb().select().from(agencies).where(eq(agencies.id, agency)))).toHaveLength(1); const after = await snapshot(); expect(after.users).toHaveLength(1); expect(after.accounts).toHaveLength(DEFAULT_COA.length);
 });
 it('preserves legacy staff bootstrap without promoting the current role', async () => {
  await getTestDb().delete(agencies).where(eq(agencies.id, agency)); role = currentRole = 'agent'; expect((await sync(request())).status).toBe(200); const after = await snapshot(); expect(after.users).toHaveLength(1); expect(after.users[0]!.role).toBe('agent'); expect(after.accounts).toHaveLength(DEFAULT_COA.length);
 });
 it('rolls back owner, agency and chart together if account provisioning fails', async () => {
  await getTestDb().delete(agencies).where(eq(agencies.id, agency)); const name = 'uat38_' + agency.replace(/\W/g, '');
  await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.agency_id='${agency}' THEN RAISE EXCEPTION 'synthetic provisioning failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER ${name} BEFORE INSERT ON chart_of_accounts FOR EACH ROW EXECUTE FUNCTION ${name}()`);
  try { expect((await sync(request())).status).toBe(500); expect((await getTestDb().select().from(agencies).where(eq(agencies.id, agency)))).toHaveLength(0); expect((await snapshot()).users).toHaveLength(0); }
  finally { await sql(`DROP TRIGGER ${name} ON chart_of_accounts; DROP FUNCTION ${name}()`); }
 });
 it.each(['', 'invalid'])('rejects a missing/invalid token before any writes', async token => { expect((await sync(request('/api/auth/sync', 'POST', token))).status).toBe(401); });
 it.skipIf(!process.env['UAT38_BENCHMARK'])('measures isolated before/after CPU, latency and statements for identical successful requests', async () => {
  const fs = await import('node:fs');
  const directory = process.env['UAT38_BASELINE_DIR']; if (!directory) throw Error('Explicit local baseline directory required');
  const baselineSettings = await import(directory + '/baseline-settings.ts');
  const baselineSync = await import(directory + '/baseline-sync.ts');
  await seedUser(); await seedAccounts(); await getTestDb().update(users).set({ role: 'owner' }).where(eq(users.id, uid));
  const before = await snapshot(); const results: object[] = [];
  for (const [name, oldHandler, newHandler, makeRequest] of [
    ['settings-context', baselineSettings.GET, settings, () => request('/api/settings?view=context', 'GET')],
    ['auth-sync-complete-account', baselineSync.POST, sync, () => request()],
  ] as const) {
    for (let n = 0; n < 3; n++) { expect((await oldHandler(makeRequest())).status).toBe(200); expect((await newHandler(makeRequest())).status).toBe(200); }
    const spy = vi.spyOn(Client.prototype, 'query');
    for (const [variant, handler] of [['before', oldHandler], ['after', newHandler]] as const) {
      const samples = [];
      for (let n = 0; n < 20; n++) {
        spy.mockClear(); const cpu = process.cpuUsage(), start = performance.now(); const response = await handler(makeRequest()); expect(response.status).toBe(200); await response.json();
        const durationMs = performance.now() - start, usage = process.cpuUsage(cpu);
        const statements = spy.mock.calls.map(([q]) => typeof q === 'string' ? q : (q as { text?: string }).text ?? '');
        samples.push({ nodeCpuMs: (usage.user + usage.system) / 1000, durationMs, selects: statements.filter(t => /^select /i.test(t)).length, writes: statements.filter(t => /^(insert|update|delete) /i.test(t)).length, statements: statements.length });
      }
      const times = samples.map(s => s.durationMs).sort((a,b) => a-b);
      results.push({ route: name, variant, samples: samples.length, nodeCpuTotalMs: samples.reduce((a,s) => a+s.nodeCpuMs,0), nodeCpuPerRequestMs: samples.reduce((a,s) => a+s.nodeCpuMs,0)/samples.length, responseP50Ms: times[9], responseP95Ms: times[18], selectsPerRequest: samples[0]!.selects, writesPerRequest: samples[0]!.writes, statementsPerRequest: samples[0]!.statements, failures: 0 });
    }
    spy.mockRestore();
  }
  const after = await snapshot(); expect(after.accounts).toEqual(before.accounts); expect(after.entries).toEqual(before.entries); expect(after.lines).toEqual(before.lines); expect(after.users[0]!.permissions).toBe(before.users[0]!.permissions); expect(after.users[0]!.role).toBe(before.users[0]!.role);
  fs.writeFileSync(directory + '/server-benchmark.json', JSON.stringify({ scope: 'local PostgreSQL and Node handler CPU; Firebase identity calls mocked identically; excludes PostgreSQL backend CPU, network auth and Vercel billing; fixed order with three warmups and 20 successful samples per variant', results, financialSnapshotPreserved: true }, null, 2));
 });

});
