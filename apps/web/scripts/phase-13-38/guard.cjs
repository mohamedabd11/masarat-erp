const {spawnSync}=require('node:child_process');const path=require('node:path');const assert=require('node:assert/strict');
const config=path.resolve(__dirname,'fixture/next.config.mjs');
const valid={PATH:process.env.PATH,MASARAT_HTTP_TEST:'isolated-13.38',MASARAT_HTTP_TEST_SOURCE:'/workspace/masarat-1338/apps/web',DATABASE_URL:'postgresql://auditlimited@localhost:55440/masarat1338_limited_http?host=%2Fworkspace%2Faudit1338%2Fsocket'};
for(const [name,env,status] of [
 ['missing approval',{},1],['foreign database',{...valid,DATABASE_URL:'postgresql://example.invalid/customer'},1],
 ['wrong database name',{...valid,DATABASE_URL:valid.DATABASE_URL.replace('limited_http','customer')},1],
 ['wrong source',{...valid,MASARAT_HTTP_TEST_SOURCE:'/workspace/other'},1],['dedicated local fixture',valid,0],
]){
 const r=spawnSync(process.execPath,['--input-type=module','-e',`await import(${JSON.stringify(config)})`],{env,encoding:'utf8'});
 assert.equal(r.status,status,name);console.log('PASS '+name);
}
