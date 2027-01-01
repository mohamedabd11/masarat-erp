// One-off empty-target initialization. No application deployment or import path.
// --direct resolves the approved Neon target via its API without a Vercel build.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');
const runtimeRole = 'masarat_runtime_prod_v1';
let admin, runtime;
const tables = async pool => (await pool.query("SELECT tablename AS name FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
async function inventory(pool) {
  const rows=[];
  for(const {name} of await tables(pool)) {assert.match(name,/^[a-z_]+$/);const count=await pool.query(`SELECT count(*)::int AS n FROM public."${name}"`);rows.push({table:name,rows:count.rows[0].n});}
  return rows;
}
(async()=>{
  const direct=process.argv.includes('--direct');
  assert.equal(process.env.MASARAT_INITIALIZE_EMPTY_TARGET,'2027-01-01-production-clean');
  let resolved, password, credentialPath;
  if(direct) {
    assert(!process.env.VERCEL_ENV, 'Direct initialization must run outside a deployment');
    resolved=await require('./resolve-clean-neon.cjs').resolveCleanNeon(process.env.NEON_API_KEY);
    credentialPath=process.env.CLEAN_TARGET_CREDENTIALS_FILE;
    assert(credentialPath&&path.isAbsolute(credentialPath),'An absolute private credential-file path is required');
    const parent=await fs.stat(path.dirname(credentialPath));
    assert.equal(parent.mode&0o077,0,'Credential directory must be private (0700)');
    password=crypto.randomBytes(32).toString('hex');
  } else {
    assert.equal(process.env.VERCEL_ENV,'preview');
    assert.equal(process.env.VERCEL_PROJECT_ID,'prj_gSsMujVrVG7qR1irzbuVLbIYvQAd');
    assert.equal(process.env.ADMIN_NEON_PROJECT_ID,'purple-frost-73503353');
    password=process.env.BOOTSTRAP_RUNTIME_PASSWORD;
  }
  assert.match(password??'',/^[a-f0-9]{64}$/);
  const url=new URL(direct?resolved.adminUrl:(process.env.ADMIN_DATABASE_URL_UNPOOLED||process.env.ADMIN_DATABASE_URL));
  url.searchParams.set('sslmode','verify-full');
  admin=new Pool({connectionString:url.href,max:1});
  const before=await inventory(admin);
  assert(before.every(row=>row.table==='gosi_rate_periods'||row.rows===0),'Target must contain no business data BEFORE initialization');
  if(direct) {
    // Write once before migration/role creation. A partial failure retains the only
    // copy of the new runtime password; never overwrite an existing credential.
    assert.equal((await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[runtimeRole])).rowCount,0,'Runtime role already exists; inspect before resuming');
    const runtimeUrl=new URL(url.href);runtimeUrl.username=runtimeRole;runtimeUrl.password=password;
    await fs.writeFile(credentialPath,JSON.stringify({neonProjectId:resolved.projectId,endpointId:resolved.endpointId,runtimeRole,databaseUrl:runtimeUrl.href}),{mode:0o600,flag:'wx'});
  }
  await migrate(drizzle(admin),{migrationsFolder:path.join(__dirname,'../../drizzle')});
  const [owner]=(await admin.query('SELECT current_user AS name')).rows;
  assert.notEqual(owner.name,runtimeRole);
  const tx=await admin.connect();
  try {
    await tx.query('BEGIN');
    const exists=await tx.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[runtimeRole]);
    if(!exists.rowCount) await tx.query(`CREATE ROLE ${runtimeRole} LOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);
    await tx.query(`GRANT USAGE ON SCHEMA public TO ${runtimeRole}`);
    await tx.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${runtimeRole}`);
    await tx.query(`REVOKE TRUNCATE,REFERENCES,TRIGGER ON ALL TABLES IN SCHEMA public FROM ${runtimeRole}`);
    await tx.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC, ${runtimeRole}`);
    await tx.query('COMMIT');
  } catch(error) {await tx.query('ROLLBACK');throw error;} finally {tx.release();}
  url.username=runtimeRole;url.password=password;
  runtime=new Pool({connectionString:url.href,max:1});
  const role=(await runtime.query(`SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,pg_has_role(current_user,$1,'MEMBER') AS inherits_admin FROM pg_roles WHERE rolname=current_user`,[owner.name])).rows[0];
  assert(Object.values(role).every(value=>value===false),'Runtime must not inherit privileged access');
  const policy=(await runtime.query(`SELECT c.relname AS name,c.relrowsecurity AS enabled,c.relforcerowsecurity AS forced,row_security_active(c.oid) AS active,
    c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS owns,
    has_table_privilege(current_user,c.oid,'TRUNCATE') AS can_truncate,
    EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='tenant_context_required_v1' AND NOT p.polpermissive) AS restrictive
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relname<>'gosi_rate_periods'`)).rows;
  assert.equal(policy.length,59);assert(policy.every(p=>p.enabled&&p.forced&&p.active&&p.restrictive&&!p.owns&&!p.can_truncate));
  assert((await inventory(runtime)).every(row=>row.table==='gosi_rate_periods'||row.rows===0));
  const probe=await runtime.connect();
  const proof=[];
  try {
    await probe.query('BEGIN');
    for(const agency of ['clean-probe-a','clean-probe-b']) {await probe.query("SELECT set_config('app.current_agency_id',$1,true)",[agency]);await probe.query('INSERT INTO agencies(id,name_ar) VALUES($1,$2)',[agency,'Rollback-only isolation probe']);}
    for(const agency of ['clean-probe-a','clean-probe-b','clean-probe-unknown']) {
      await probe.query("SELECT set_config('app.current_agency_id',$1,true)",[agency]);
      const ids=(await probe.query('SELECT id FROM agencies')).rows.map(r=>r.id);
      assert.deepEqual(ids,agency==='clean-probe-unknown'?[]:[agency]);proof.push({scope:agency.split('-').at(-1),visible:ids.length,PASS:true});
    }
  } finally {await probe.query('ROLLBACK');probe.release();}
  const after=await inventory(admin);assert.equal(after.length,60);
  assert(after.every(row=>row.table==='gosi_rate_periods'?row.rows===7:row.rows===0),'Privileged final inventory must be clean');
  console.log(JSON.stringify({event:'clean_target_initialized',capturedAt:new Date().toISOString(),execution:direct?'direct-no-deployment':'preview-build',vercelProjectId:'prj_gSsMujVrVG7qR1irzbuVLbIYvQAd',neonProjectId:direct?resolved.projectId:process.env.ADMIN_NEON_PROJECT_ID,
    businessRows:0,referenceRows:7,publicTables:60,forcedRestrictedBusinessTables:59,runtimeRestricted:true,rollbackOnlyTenantProof:proof,importsPreviewData:false,
    connectionTemplate:{hostname:url.hostname,port:url.port||'5432',database:decodeURIComponent(url.pathname.slice(1)),username:runtimeRole,sslmode:'verify-full'},tables:after}));
  if(!direct) {await fs.mkdir('public',{recursive:true});await fs.writeFile('public/index.html','<!doctype html><html lang="en"><title>Initialization evidence</title><p>Resource preparation only. No application or Production deployment.</p></html>');}
})().catch(error=>{console.error(JSON.stringify({event:'clean_target_initialization_failed',errorType:error.name,code:error.code??null}));process.exitCode=1}).finally(async()=>{await runtime?.end();await admin?.end();});
