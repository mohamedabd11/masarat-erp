import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { eq, sql } from 'drizzle-orm';
import { agencies, users, customers, idempotencyKeys, journalEntries, journalLines, pnrRecords, tickets, ticketCoupons } from '@/lib/schema';
import { beginRequestScope, getTenantAgencyId, runWithTenant } from '@/lib/tenant-context';
import { verifyAuth, handleApiError } from '@/lib/api-auth';
import { requirePlatformAdmin } from '@/lib/platform-admin-auth';
import { requireCronAuth } from '@/lib/cron-auth';
import { STRICT_TENANT_MIGRATION } from '@/lib/strict-tenant-migration';

// Exercise the ACTUAL db.ts Drizzle adapter and context binding. Only the wire
// transport changes to pg because Neon WebSockets cannot address local sockets.
const transport = vi.hoisted(() => ({ pools: [] as Pool[] }));
vi.mock('@neondatabase/serverless', async () => {
  const { Pool } = await import('pg');
  const actual = await vi.importActual<typeof import('@neondatabase/serverless')>('@neondatabase/serverless');
  return { ...actual, Pool: class extends actual.Pool { constructor(config: object) { super(config); const wire = new Pool({ ...config, max: 1 }); transport.pools.push(wire); this.connect = wire.connect.bind(wire) as unknown as typeof this.connect; this.query = wire.query.bind(wire) as typeof this.query; this.end = wire.end.bind(wire) as typeof this.end; } } };
});
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp() {} }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => ({success:true}), getClientIp: () => '127.0.0.1' }));
const identity = vi.hoisted(() => ({
  disabled: false, currentAgency: undefined as string | undefined,
  revoked: new Set<string>(),
  claims: {} as Record<string, { uid: string; email: string; email_verified?: boolean; agencyId?: string; role: string }>,
}));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({
  async verifyIdToken(token: string, checkRevoked?: boolean) { await new Promise(r => setTimeout(r, 1)); if (!identity.claims[token] || (checkRevoked && identity.revoked.has(token))) throw Error('invalid or revoked'); return identity.claims[token]; },
  async getUserByEmail() { throw {code:'auth/user-not-found'}; },
  async createUser({email}: {email:string}) { return {uid:'new-registration',email}; },
  async setCustomUserClaims(uid:string,claims:{agencyId:string;role:string}) {identity.claims.registered={uid,email:'new@example.invalid',...claims};},
  async deleteUser() {},
  async getUser(uid: string) { const claim = Object.values(identity.claims).find(c => c.uid === uid)!; return { uid, email: claim.email, emailVerified: claim.email_verified === true, disabled: identity.disabled, customClaims: { ...claim, ...(identity.currentAgency ? { agencyId: identity.currentAgency } : {}) } }; },
}) }));

const suffix = crypto.randomUUID().replaceAll('-', '');
const name = 'strict_' + suffix, role = 'runtime_' + suffix;
const runtimePassword = crypto.randomUUID();
const a = 'agency-a', b = 'agency-b';
let admin: Pool, restricted: Pool, master: Pool, server: Server, origin: string;
let db: typeof import('@/lib/db').db;
const req = (token: string, path = '/api/customers') => new Request('http://local' + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
const ownUrl = (user: string) => { const url = new URL(process.env.TEST_DATABASE_URL!); url.pathname = '/' + name; url.username = user; if (user === role) url.password = runtimePassword; return url.href; };

describe.skipIf(!process.env.TEST_DATABASE_URL)('strict runtime: real database, API continuations and connection reuse', () => {
  beforeAll(async () => {
    const testUrl = new URL(process.env.TEST_DATABASE_URL!);
    if (!['localhost','127.0.0.1','postgres'].includes(testUrl.hostname) && !testUrl.searchParams.get('host')?.startsWith('/workspace/')) throw Error('Local isolated cluster required');
    master = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    await master.query(`CREATE DATABASE ${name}`);
    admin = new Pool({ connectionString: ownUrl(new URL(process.env.TEST_DATABASE_URL!).username) });
    await migrate(drizzle(admin), { migrationsFolder: './drizzle' });
    await admin.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS PASSWORD '${runtimePassword}'; GRANT USAGE ON SCHEMA public TO ${role}; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
    restricted = new Pool({ connectionString: ownUrl(role), max: 1 });
    process.env.DATABASE_URL = ownUrl(role); process.env.ADMIN_DATABASE_URL = ownUrl(new URL(process.env.TEST_DATABASE_URL!).username);
    process.env.SUPER_ADMIN_EMAIL = 'root@example.invalid'; process.env.CRON_SECRET = 'synthetic-cron-secret';
    db = (await import('@/lib/db')).db;
    const seed = drizzle(admin);
    for (const id of [a,b]) {
      await seed.insert(agencies).values({ id, nameAr: id, subscriptionStatus: 'active', subscriptionEndDate: new Date('2099-01-01'), smtpPassword: 'secret-' + id });
      await seed.insert(users).values({ id: 'user-' + id, agencyId: id, email: id + '@example.invalid', nameAr: id, role: 'admin' });
      await seed.insert(customers).values({ id: 'customer-' + id, agencyId: id, nameAr: id });
      await seed.insert(idempotencyKeys).values({ id: 'key-' + id, agencyId: id, status: 'complete', result: { secret: id } });
      await seed.insert(journalEntries).values({ id: 'entry-' + id, agencyId: id, entryNumber: 'JE-' + id, date: '2027-01-01', totalDebitHalalas: 100, totalCreditHalalas: 100 });
      await seed.insert(journalLines).values([{ id: 'debit-' + id, agencyId: id, entryId: 'entry-' + id, accountCode: '1100', debitHalalas: 100 }, { id: 'credit-' + id, agencyId: id, entryId: 'entry-' + id, accountCode: '3100', creditHalalas: 100 }]);
      await seed.insert(pnrRecords).values({id:'pnr-'+id,agencyId:id,pnrCode:'PNR-'+id});
      await seed.insert(tickets).values({id:'ticket-'+id,agencyId:id,pnrId:'pnr-'+id,passengerName:'Synthetic'});
      await seed.insert(ticketCoupons).values({id:'coupon-'+id,ticketId:'ticket-'+id,segmentIndex:0});
      identity.claims[id] = { uid: 'user-' + id, email: id + '@example.invalid', agencyId: id, role: 'owner' };
    }
    identity.claims.root = { uid: 'root', email: process.env.SUPER_ADMIN_EMAIL, email_verified: true, role: 'owner' };
    identity.claims.empty = { uid: 'nobody', email: 'nobody@example.invalid', role: 'owner' };
    identity.claims.wrong = { ...identity.claims[a]!, agencyId: b };
    identity.claims.viewer = { ...identity.claims[a]!, role: 'viewer' };
    const { GET: settings } = await import('@/app/api/settings/route');
    const { GET: customer } = await import('@/app/api/customers/[id]/route');
    const { GET: adminAgencies } = await import('@/app/api/admin/agencies/route');
    server = createServer(async (incoming, outgoing) => {
      const request = new Request('http://local' + incoming.url, { headers: incoming.headers as Record<string,string> });
      try {
        let result: Response;
        if (incoming.url!.startsWith('/api/settings')) result = await settings(request);
        else if (incoming.url!.startsWith('/api/admin')) result = await adminAgencies(request);
        else if (incoming.url!.startsWith('/api/customers/')) result = await customer(request, { params: { id: incoming.url!.split('/').at(-1)! } });
        else { await verifyAuth(request); result = Response.json(await db.select({ id: customers.id }).from(customers)); }
        outgoing.writeHead(result.status, Object.fromEntries(result.headers)); outgoing.end(await result.text());
      } catch (error) { const result = handleApiError(error, 'synthetic_strict_test'); outgoing.writeHead(result.status); outgoing.end(await result.text()); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await Promise.all(transport.pools.map(pool => pool.end()));
    await restricted?.end(); await admin?.end();
    const pending = await master.query('SELECT pid,usename,state,query FROM pg_stat_activity WHERE datname=$1',[name]);
    expect(pending.rows).toEqual([]);
    if (master) { await master.query(`DROP DATABASE ${name} WITH (FORCE)`); await master.query(`DROP ROLE IF EXISTS ${role}`); await master.end(); }
  });
  it('keeps generated SQL and activation SQL identical', () => {
    expect(STRICT_TENANT_MIGRATION).toBe(readFileSync('./drizzle/0017_strict_tenant_context.sql','utf8'));
  });
  it('has a restrictive forced policy on EVERY business table, including agencies, retries and child coupons', async () => {
    const tables = await admin.query(`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='tenant_context_required_v1' AND NOT p.polpermissive) restrictive FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname<>'gosi_rate_periods'`);
    expect(tables.rows).toHaveLength(59);
    for (const t of tables.rows) {
      expect(t, t.relname).toMatchObject({ relrowsecurity:true, relforcerowsecurity:true, restrictive:true });
      const rows = await restricted.query(`SELECT count(*)::int AS n FROM public.${t.relname}`);
      expect(rows.rows[0].n, t.relname).toBe(0);
    }
    expect((await restricted.query('SELECT count(*)::int n FROM gosi_rate_periods')).rows[0].n).toBe(7);
    await expect(restricted.query("INSERT INTO gosi_rate_periods (id,scheme,effective_from,pension_employee_rate_bps,pension_employer_rate_bps,saned_employee_rate_bps,saned_employer_rate_bps,occupational_employer_rate_bps) VALUES ('bad','old','2099-01-01',1,1,1,1,1)")).rejects.toMatchObject({ code:'42501' });
    await expect(restricted.query('SET ROLE ' + new URL(process.env.TEST_DATABASE_URL!).username)).rejects.toMatchObject({ code:'42501' });
  });
  it('denies wrong/missing context and cross-agency writes, and resets reused raw connections', async () => {
    for (const context of ['', 'unknown', a, b, '']) {
      const client = await restricted.connect();
      try {
        await client.query('BEGIN'); await client.query("SELECT set_config('app.current_agency_id',$1,true)",[context]);
        const rows = await client.query('SELECT id FROM customers ORDER BY id');
        expect(rows.rows.map(r=>r.id)).toEqual([a,b].includes(context) ? ['customer-'+context] : []);
        expect((await client.query('SELECT id FROM ticket_coupons ORDER BY id')).rows.map(r=>r.id)).toEqual([a,b].includes(context)?['coupon-'+context]:[]);
        expect((await client.query('SELECT id FROM idempotency_keys ORDER BY id')).rows.map(r=>r.id)).toEqual([a,b].includes(context)?['key-'+context]:[]);
        if (context===a) await expect(client.query("INSERT INTO customers(id,agency_id,name_ar) VALUES ('cross','agency-b','denied')")).rejects.toMatchObject({code:'42501'});
      } finally { await client.query('ROLLBACK'); client.release(); }
      expect((await restricted.query('SELECT count(*)::int n FROM idempotency_keys')).rows[0].n).toBe(0);
    }
  });
  it('binds bare Drizzle queries, transactions, prepared reads, errors and repeated A/B connection reuse', async () => {
    beginRequestScope(); await expect(db.select().from(customers)).rejects.toMatchObject({cause:{message:'Missing agency context'}});
    for (const agency of [a,b,a,b]) await runWithTenant(agency, async () => {
      expect((await db.select().from(customers)).map(r=>r.agencyId)).toEqual([agency]);
      expect((await db.select().from(idempotencyKeys).prepare('scoped_replay').execute()).map(r=>r.agencyId)).toEqual([agency]);
      await expect(db.execute(sql`select nonexistent_synthetic_column from customers`)).rejects.toMatchObject({cause:{code:'42703'}});
      await db.transaction(async tx => { expect((await tx.select().from(customers)).map(r=>r.agencyId)).toEqual([agency]); await tx.update(customers).set({ nameAr: 'authorized-' + agency }).where(eq(customers.id, 'customer-' + agency)); });
    });
    beginRequestScope(); await expect(db.transaction(async ()=>null)).rejects.toThrow('Missing agency context');
  });
  it('authorizes awaited API continuations without leaking across concurrent HTTP requests or keep-alive', async () => {
    const calls = Array.from({length:12},(_,i)=>i%2?a:b);
    for (const round of [calls, calls.slice().reverse()]) {
      await Promise.all(round.map(async token => { const response = await fetch(origin+'/api/probe', {headers:{Authorization:'Bearer '+token}}); expect(response.status).toBe(200); expect(await response.json()).toEqual([{id:'customer-'+token}]); }));
    }
    for (const [token, status] of [['',401], ['invalid',401], ['empty',401], ['wrong',403]] as const) {
      const response = await fetch(origin+'/api/probe', {headers:{Authorization:'Bearer '+token}}); expect(response.status).toBe(status); expect(await response.text()).not.toContain('customer-');
    }
  });
  it('preserves actual settings and customer APIs while rejecting foreign documents and role revocation', async () => {
    for (const token of [a,b]) {
      const response = await fetch(origin+'/api/settings?view=context',{headers:{Authorization:'Bearer '+token}}); expect(response.status).toBe(200); const text=await response.text(); expect(text).toContain('"nameAr":"'+token+'"'); expect(text).not.toContain('secret-');
      const foreign = await fetch(origin+'/api/customers/customer-'+(token===a?b:a),{headers:{Authorization:'Bearer '+token}}); expect(foreign.status).toBe(404);
    }
    await drizzle(admin).update(users).set({isActive:false}).where(eq(users.id,'user-'+a));
    expect((await fetch(origin+'/api/settings?view=context',{headers:{Authorization:'Bearer '+a}})).status).toBe(403);
    await drizzle(admin).update(users).set({isActive:true}).where(eq(users.id,'user-'+a));
    await expect(verifyAuth(req('viewer','/api/accounting/journal'))).rejects.toMatchObject({status:403}); expect(getTenantAgencyId()).toBeUndefined();
    identity.currentAgency=b;
    await expect(verifyAuth(req(a),{currentIdentity:true})).rejects.toMatchObject({status:403}); expect(getTenantAgencyId()).toBeUndefined(); identity.currentAgency=undefined;
  });
  it('requires explicit fresh platform/job authorization; ordinary root auth cannot become global', async () => {
    await verifyAuth(req('root')); await expect(db.select().from(agencies)).rejects.toMatchObject({cause:{message:'Missing agency context'}});
    expect((await fetch(origin+'/api/admin/agencies',{headers:{Authorization:'Bearer '+a}})).status).toBe(403);
    expect((await fetch(origin+'/api/admin/agencies',{headers:{Authorization:'Bearer root'}})).status).toBe(200);
    await requirePlatformAdmin(req('root')); expect((await db.select().from(agencies)).map(r=>r.id).sort()).toEqual([a,b]);
    expect((await runWithTenant(a,()=>db.select().from(agencies))).map(r=>r.id)).toEqual([a]);
    identity.disabled=true; await expect(requirePlatformAdmin(req('root'))).rejects.toThrow('FORBIDDEN'); await expect(db.select().from(agencies)).rejects.toMatchObject({cause:{message:'Missing agency context'}}); identity.disabled=false;
    expect(await requireCronAuth(new Request('http://local/api/jobs/expire-pnrs',{headers:{Authorization:'Bearer '+process.env.CRON_SECRET}}),'expire-pnrs')).toBeNull();
    expect((await db.select().from(agencies))).toHaveLength(2);
    expect((await requireCronAuth(req(a),'expire-pnrs'))?.status).toBe(401); await expect(db.select().from(agencies)).rejects.toMatchObject({cause:{message:'Missing agency context'}});
  });
  it('survives an older deployment reinstalling the fail-open permissive policy', async () => {
    await admin.query("DROP POLICY agency_isolation ON customers; CREATE POLICY agency_isolation ON customers AS PERMISSIVE FOR ALL USING (current_setting('app.current_agency_id',true) IS NULL OR current_setting('app.current_agency_id',true)='' OR agency_id=current_setting('app.current_agency_id',true))");
    expect((await restricted.query('SELECT count(*)::int n FROM customers')).rows[0].n).toBe(0);
    const balances=await admin.query('SELECT agency_id, sum(debit_halalas)::int debit,sum(credit_halalas)::int credit FROM journal_lines GROUP BY agency_id ORDER BY agency_id');
    expect(balances.rows).toEqual([{agency_id:a,debit:100,credit:100},{agency_id:b,debit:100,credit:100}]);
  });

  it('binds the verified platform UID for real subscription changes, denies tenant/revoked actors and preserves the other agency', async () => {
    const { POST: action } = await import('@/app/api/admin/action/route');
    const snapshot = async (id: string) => (await admin.query('SELECT is_active,plan,subscription_status,subscription_starts_at,subscription_end_date,trial_end_date,max_users,updated_at FROM agencies WHERE id=$1',[id])).rows[0];
    const originalA=await snapshot(a), originalB=await snapshot(b);
    const call = (token: string, agencyId: string, kind: string, value?: number) => action(new Request('http://local/api/admin/action', { method:'POST', headers:{Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({agencyId,action:kind,value}) }));
    vi.stubEnv('SUPER_ADMIN_UID','root'); vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID','masarat-erp-production');
    try {
      await verifyAuth(req('root'));expect(getTenantAgencyId()).toBeUndefined();
      await expect(db.select().from(agencies)).rejects.toMatchObject({cause:{message:'Missing agency context'}});
      for (const token of [a,b]) expect((await call(token,b,'suspend')).status).toBe(403);
      identity.revoked.add('root');expect((await call('root',b,'suspend')).status).toBe(403);await expect(verifyAuth(req('root'))).rejects.toMatchObject({status:403});identity.revoked.clear();
      expect(await snapshot(a)).toEqual(originalA);expect(await snapshot(b)).toEqual(originalB);
      expect((await call('root',a,'activate_month')).status).toBe(200);
      expect((await call('root',a,'set_max_users',7)).status).toBe(200);
      const active=await snapshot(a);expect(active).toMatchObject({is_active:true,plan:'active',subscription_status:'active',max_users:7});
      expect((await call('root',a,'suspend')).status).toBe(200);
      await expect(verifyAuth(req(a))).rejects.toMatchObject({status:403});
      identity.claims.imposter={...identity.claims[a]!,email:identity.claims.root!.email,email_verified:true};
      await expect(verifyAuth(req('imposter'))).rejects.toMatchObject({status:403});
      await expect(verifyAuth(req(b))).resolves.toMatchObject({agencyId:b});
      expect((await call('root',a,'reactivate')).status).toBe(200);
      const resumed=await snapshot(a);expect(resumed).toMatchObject({is_active:true,plan:active.plan,subscription_status:active.subscription_status,max_users:7,subscription_starts_at:active.subscription_starts_at,subscription_end_date:active.subscription_end_date,trial_end_date:active.trial_end_date});
      await expect(verifyAuth(req(a))).resolves.toMatchObject({agencyId:a});expect(await snapshot(b)).toEqual(originalB);
    } finally {
      identity.revoked.clear();delete identity.claims.imposter;vi.unstubAllEnvs();
      await admin.query('UPDATE agencies SET is_active=$2,plan=$3,subscription_status=$4,subscription_starts_at=$5,subscription_end_date=$6,trial_end_date=$7,max_users=$8,updated_at=$9 WHERE id=$1',[a,originalA.is_active,originalA.plan,originalA.subscription_status,originalA.subscription_starts_at,originalA.subscription_end_date,originalA.trial_end_date,originalA.max_users,originalA.updated_at]);
    }
  });

  it('keeps narrow settings projections free of SMTP/ZATCA secrets at SQL and response boundaries', async () => {
    const {Client}=await import('pg');const spy=vi.spyOn(Client.prototype,'query');
    try {for(const view of ['document','vat','quote','support']) {
      spy.mockClear();const response=await fetch(origin+'/api/settings?view='+view,{headers:{Authorization:'Bearer '+a}});expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('secret-');
      const queries=spy.mock.calls.map(([q])=>typeof q==='string'?q:(q as {text?:string}).text??'');
      expect(queries.join(' ')).not.toMatch(/smtp_password|zatca_private_key|zatca_production_secret/);
    }} finally {spy.mockRestore();}
  });
  it('denies activation to ordinary users, disabled platform accounts and a wrong deployment target', async () => {
    const {POST: activate}=await import('@/app/api/admin/tenant-isolation/route');
    expect((await activate(req(a))).status).toBe(403);
    identity.disabled=true;expect((await activate(req('root'))).status).toBe(403);identity.disabled=false;
    const response=await activate(new Request('http://local/api/admin/tenant-isolation',{method:'POST',headers:{Authorization:'Bearer root','content-type':'application/json'},body:JSON.stringify({action:'activate-strict-tenant-rls-v1',expectedBuild:'incorrect'})}));
    expect(response.status).toBe(409);
  });
  it('posts one balanced journal and replays it once under the restricted role; wrong or missing scope cannot post', async () => {
    const {postOnce}=await import('@/lib/post-once');
    const body={idempotencyKey:'strict-posting-replay'};
    const post=vi.fn(async (tx: import('@/lib/db').Tx)=>{
      await tx.insert(journalEntries).values({id:'scoped-post',agencyId:a,entryNumber:'JE-SCOPED',date:'2027-01-01',isPosted:true,totalDebitHalalas:125,totalCreditHalalas:125});
      await tx.insert(journalLines).values([{id:'scoped-post-dr',agencyId:a,entryId:'scoped-post',accountCode:'1100',debitHalalas:125},{id:'scoped-post-cr',agencyId:a,entryId:'scoped-post',accountCode:'3100',creditHalalas:125}]);
      return {journalEntryId:'scoped-post'};
    });
    const first=await runWithTenant(a,()=>postOnce(a,'processPayment',body,post));
    const replay=await runWithTenant(a,()=>postOnce(a,'processPayment',body,post));
    expect(first.replayed).toBe(false);expect(replay.replayed).toBe(true);expect(replay.result).toEqual(first.result);expect(post).toHaveBeenCalledTimes(1);
    const total=await admin.query('SELECT sum(debit_halalas)::int debit,sum(credit_halalas)::int credit FROM journal_lines WHERE entry_id=$1',['scoped-post']);expect(total.rows[0]).toEqual({debit:125,credit:125});
    await expect(runWithTenant(b,()=>postOnce(a,'processPayment',{idempotencyKey:'cross-post'},post))).rejects.toMatchObject({cause:{code:'42501'}});
    beginRequestScope();await expect(postOnce(a,'processPayment',{idempotencyKey:'unbound-post'},post)).rejects.toThrow('Missing agency context');expect(post).toHaveBeenCalledTimes(1);
  });
  it('keeps authorized public registration atomic under strict agencies/users/account policies', async () => {
    const {POST: register} = await import('@/app/api/auth/register/route');
    const response=await register(new Request('http://local/api/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({agencyNameAr:'Synthetic onboarding',adminEmail:'new@example.invalid',adminNameAr:'Synthetic owner',password:'synthetic-local-only'})}));
    expect(response.status).toBe(200);const {agencyId}=await response.json();expect(agencyId).toBeTruthy();
    const counts=await admin.query('SELECT (SELECT count(*)::int FROM users WHERE agency_id=$1) users,(SELECT count(*)::int FROM chart_of_accounts WHERE agency_id=$1) accounts',[agencyId]);
    expect(counts.rows[0].users).toBe(1);expect(counts.rows[0].accounts).toBeGreaterThan(20);
    await verifyAuth(req('registered'));expect((await db.select().from(agencies)).map(r=>r.id)).toEqual([agencyId]);
  });

});
