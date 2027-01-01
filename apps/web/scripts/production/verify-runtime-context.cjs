// Read-only managed-database proof. Run where sensitive database credentials live.
const assert = require('node:assert/strict');
const { neon } = require('@neondatabase/serverless');
(async () => {
  assert.equal(process.env.VERCEL_ENV, 'preview');
  assert.equal(process.env.VERCEL_PROJECT_ID, 'prj_bo2oCPYyCVU3TrXe7CB1SZtMBJrW');
  const [a,b] = [process.env.VERIFY_AGENCY_A, process.env.VERIFY_AGENCY_B];
  assert(a && b && a !== b);
  const admin = neon(process.env.ADMIN_DATABASE_URL), runtime = neon(process.env.DATABASE_URL);
  const chosen = await admin.query('SELECT id FROM agencies WHERE id=ANY($1::text[])',[ [a,b] ]);
  assert.equal(chosen.length,2);
  const unknown = 'readiness-no-such-agency';
  assert.equal((await admin.query('SELECT id FROM agencies WHERE id=$1',[unknown])).length,0);
  const proofs=[];
  for(const [label,agency,foreign] of [['A',a,b],['B',b,a],['wrong',unknown,a]]) {
    const rows=await runtime.transaction([
      runtime.query("SELECT set_config('app.current_agency_id',$1,true)",[agency]),
      runtime.query(`SELECT
        (SELECT count(*)::int FROM agencies WHERE id=$1) AS own_agency,
        (SELECT count(*)::int FROM users WHERE agency_id=$1) AS own_users,
        (SELECT count(*)::int FROM invoices WHERE agency_id=$1) AS own_invoices,
        (SELECT count(*)::int FROM agencies WHERE id=$2) AS foreign_agencies,
        (SELECT count(*)::int FROM users WHERE agency_id=$2) AS foreign_users,
        (SELECT count(*)::int FROM customers WHERE agency_id=$2) AS foreign_customers,
        (SELECT count(*)::int FROM invoices WHERE agency_id=$2) AS foreign_invoices,
        (SELECT count(*)::int FROM documents WHERE agency_id=$2) AS foreign_documents,
        (SELECT count(*)::int FROM idempotency_keys WHERE agency_id=$2 OR agency_id IS NULL) AS foreign_or_unowned_retry_keys,
        (SELECT count(*)::int FROM ticket_coupons c JOIN tickets t ON t.id=c.ticket_id WHERE t.agency_id=$2) AS foreign_coupons`,[agency,foreign]),
    ],{readOnly:true,isolationLevel:'RepeatableRead'});
    const result=rows[1][0];
    for(const [key,value] of Object.entries(result)) if(key.startsWith('foreign_') || label==='wrong') assert.equal(value,0,key);
    if(label!=='wrong') { assert.equal(result.own_agency,1);assert(result.own_users>0);assert(result.own_invoices>0); }
    proofs.push({label,...result,PASS:true});
  }
  const [unbound]=await runtime.query('SELECT (SELECT count(*)::int FROM agencies)+(SELECT count(*)::int FROM users)+(SELECT count(*)::int FROM invoices)+(SELECT count(*)::int FROM idempotency_keys) AS n');
  assert.equal(unbound.n,0);
  console.log(JSON.stringify({event:'runtime_context_verified',capturedAt:new Date().toISOString(),proofs,unboundRows:0,readOnly:true,financialWrites:false,databaseAddress:{hostname:new URL(process.env.DATABASE_URL).hostname,database:decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1))}}));
})().catch(error=>{console.error(JSON.stringify({event:'runtime_context_verification_failed',errorType:error.name,code:error.code??null}));process.exitCode=1});
