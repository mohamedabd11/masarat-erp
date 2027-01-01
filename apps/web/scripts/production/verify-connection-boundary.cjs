// One negative authentication check against the other owned Neon target.
// Credentials are never logged or stored in the other project's environment.
const assert=require('node:assert/strict');
const {neon}=require('@neondatabase/serverless');
(async()=>{
 assert.equal(process.env.VERCEL_ENV,'preview');
 assert(['prj_bo2oCPYyCVU3TrXe7CB1SZtMBJrW','prj_gSsMujVrVG7qR1irzbuVLbIYvQAd'].includes(process.env.VERCEL_PROJECT_ID));
 const url=new URL(process.env.DATABASE_URL);const host=process.env.OTHER_DATABASE_HOST,name=process.env.OTHER_DATABASE_NAME;
 assert.match(host??'',/^[a-z0-9.-]+\.neon\.tech$/);assert.match(name??'',/^[a-zA-Z0-9_-]+$/);
 assert.notEqual(url.hostname.replace('-pooler',''),host.replace('-pooler',''));
 assert.equal((await neon(url.href).query('SELECT 1 AS n'))[0].n,1);
 url.hostname=host;url.pathname='/'+name;
 let denied=false,code;
 try{await neon(url.href).query('SELECT 1 AS n');}catch(error){code=error.code;assert(['28P01','28000'].includes(code),'Expected authentication rejection, not a network/query failure');denied=true;}
 assert(denied,'Cross-project database credentials were accepted');
 console.log(JSON.stringify({event:'database_connection_boundary_verified',projectId:process.env.VERCEL_PROJECT_ID,ownConnectionSucceeded:true,crossConnectionDenied:true,sqlState:code,financialWrites:false,PASS:true}));
})().catch(error=>{console.error(JSON.stringify({event:'database_connection_boundary_failed',errorType:error.name,code:error.code??null}));process.exitCode=1});
