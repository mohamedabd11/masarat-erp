const {test}=require('node:test');
const assert=require('node:assert/strict');
const {resolveCleanNeon,PROJECT_ID}=require('./resolve-clean-neon.cjs');
const key='synthetic-key-for-provider-test';
const host='ep-independent-synthetic.us-east-1.aws.neon.tech';
function provider(change={}) {
  const calls=[];
  const request=async(url,options)=>{
    calls.push(url);assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,'Bearer '+key);
    const data=url.includes('/endpoints')?{endpoints:[{id:'ep-independent-synthetic',host,project_id:PROJECT_ID,type:'read_write'}]}:url.includes('/connection_uri')?{uri:'postgresql://neondb_owner:synthetic-password@'+host+'/neondb'}:{project:{id:PROJECT_ID}};
    const body=change.body?change.body(url,data):data;
    return {ok:change.status?false:true,status:change.status||200,json:async()=>body};
  };
  return {request,calls};
}
test('missing owner authorization makes no network request',async()=>{
  const mock=provider();await assert.rejects(resolveCleanNeon(undefined,mock.request),/NEON_API_KEY/);assert.equal(mock.calls.length,0);
});
test('provider resolves only the fixed project and exact endpoint without writes',async()=>{
  const mock=provider();const result=await resolveCleanNeon(key,mock.request);
  assert.equal(result.projectId,PROJECT_ID);assert.equal(new URL(result.adminUrl).hostname,host);assert.equal(new URL(result.adminUrl).searchParams.get('sslmode'),'verify-full');
  assert.equal(mock.calls.length,3);assert(mock.calls.every(x=>x.startsWith('https://console.neon.tech/api/v2/projects/'+PROJECT_ID)));
});
test('unauthorized provider response stops before endpoint or credential discovery',async()=>{
  const mock=provider({status:403});await assert.rejects(resolveCleanNeon(key,mock.request),/HTTP 403/);assert.equal(mock.calls.length,1);
});
test('wrong project, foreign endpoint or ambiguous writable endpoints fail closed',async()=>{
  for(const body of [
    (url,data)=>data.project?{project:{id:'staging'}}:data,
    (url,data)=>data.endpoints?{endpoints:[{...data.endpoints[0],project_id:'staging'}]}:data,
    (url,data)=>data.endpoints?{endpoints:[...data.endpoints,...data.endpoints]}:data,
  ]) {const mock=provider({body});await assert.rejects(resolveCleanNeon(key,mock.request));assert(mock.calls.length<=2);}
});
test('foreign URI or database, including a pooled endpoint, never reaches initialization',async()=>{
  for(const uri of ['postgresql://neondb_owner:p@ep-staging.aws.neon.tech/neondb','postgresql://neondb_owner:p@'+host+'/staging','postgresql://other:p@'+host+'/neondb','postgresql://neondb_owner:p@'+host.replace('ep-independent-synthetic.','ep-independent-synthetic-pooler.')+'/neondb']) {
    const mock=provider({body:(url,data)=>data.uri?{uri}:data});await assert.rejects(resolveCleanNeon(key,mock.request));
  }
});
