// Run inside the authorized Preview build: credentials stay in Vercel; never print or export them.
// Additive metadata DDL only. No accounting, agency, identity or subscription rows are changed.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{neon}=require('@neondatabase/serverless');
(async()=>{
 assert.equal(process.env.VERCEL_ENV,'preview','This setup check is Preview-only');
 assert(process.env.ADMIN_DATABASE_URL&&process.env.DATABASE_URL,'Separate admin/runtime configuration is required');
 const admin=neon(process.env.ADMIN_DATABASE_URL),runtime=neon(process.env.DATABASE_URL);
 const role=decodeURIComponent(new URL(process.env.DATABASE_URL).username),quoted='"'+role.replaceAll('"','""')+'"';
 const ddl=fs.readFileSync(path.resolve(__dirname,'../../drizzle/0016_financial_statement_reviews.sql'),'utf8').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean);
 await admin.transaction([...ddl.map(s=>admin.query(s)),admin.query(`GRANT SELECT, INSERT, UPDATE ON financial_statement_reviews TO ${quoted}`)]);
 const [row]=await runtime.query(`SELECT c.relrowsecurity AS enabled,c.relforcerowsecurity AS forced,
  row_security_active(c.oid) AS active,
  EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='financial_review_context_required' AND NOT p.polpermissive) AS restrictive,
  (has_table_privilege(current_user,c.oid,'SELECT') AND has_table_privilege(current_user,c.oid,'INSERT') AND has_table_privilege(current_user,c.oid,'UPDATE')) AS privileges
  FROM pg_class c WHERE c.oid='public.financial_statement_reviews'::regclass`);
 assert(row&&row.enabled&&row.forced&&row.active&&row.restrictive&&row.privileges,'Review isolation or runtime privileges are incomplete');
 const [unbound]=await runtime.query('SELECT count(*)::integer AS n FROM financial_statement_reviews');assert.equal(unbound.n,0,'Unbound metadata read must be empty');
 console.log(JSON.stringify({event:'financial_review_storage_verified',environment:'preview',additiveMetadataSetup:true,rlsEnabled:true,rlsForced:true,runtimeRlsActive:true,restrictiveContextPolicy:true,runtimePrivilegesVerified:true,unboundReadEmpty:true,financialWrites:false}));
})().catch(error=>{console.error(JSON.stringify({event:'financial_review_storage_verification_failed',errorType:error?.name??'unknown',code:error?.code??null}));process.exitCode=1});
