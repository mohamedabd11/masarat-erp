// Synthetic private objects only. Never copies a store credential to another project.
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs/promises');
const {put,get,del,list}=require('@vercel/blob');
const prefix='codex-readiness-isolation/';
const allowed=['prj_bo2oCPYyCVU3TrXe7CB1SZtMBJrW','prj_gSsMujVrVG7qR1irzbuVLbIYvQAd'];
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const validate=url=>{const u=new URL(url);assert.equal(u.protocol,'https:');assert(u.hostname.endsWith('.blob.vercel-storage.com'));assert(u.pathname.startsWith('/'+prefix));return u;};
async function own(url){validate(url);const data=await get(url,{access:'private'});assert(data&&data.statusCode===200);return new Response(data.stream).text();}
async function denied(url){validate(url);try{const data=await get(url,{access:'private'});assert.equal(data,null,'Foreign object must not be readable');return 'not-found';}catch(error){if(['BlobAccessError','BlobNotFoundError','BlobStoreNotFoundError'].includes(error.name))return error.name;throw error;}}
(async()=>{
 assert.equal(process.env.VERCEL_ENV,'preview');assert(allowed.includes(process.env.VERCEL_PROJECT_ID));
 const phase=process.env.STORAGE_PROBE_PHASE;const result={event:'storage_isolation_probe',phase,projectId:process.env.VERCEL_PROJECT_ID,capturedAt:new Date().toISOString()};
 if(['source-create','target-create'].includes(phase)) {
  assert.equal(process.env.VERCEL_PROJECT_ID,allowed[phase==='source-create'?0:1]);
  const content='Masarat independent private storage probe '+crypto.randomUUID();
  const object=await put(prefix+crypto.randomUUID()+'.txt',content,{access:'private',contentType:'text/plain'});
  result.fixtureUrl=object.url;result.fixtureSha256=hash(content);assert.equal(await own(object.url),content);
  const unsigned=await fetch(object.url);assert([401,403,404].includes(unsigned.status));result.unsignedStatus=unsigned.status;result.authenticatedOwnRead=true;
  if(phase==='target-create') {const foreign=process.env.OTHER_STORAGE_PROBE_URL;assert(foreign);assert.notEqual(validate(object.url).hostname,validate(foreign).hostname);result.foreignRead=await denied(foreign);result.credentialsIndependent=true;}
  result.temporaryFixtureRetained=true;
 } else {
  assert(['source-final','source-cleanup','target-cleanup'].includes(phase));assert.equal(process.env.VERCEL_PROJECT_ID,allowed[phase==='target-cleanup'?1:0]);
  const mine=process.env.OWN_STORAGE_PROBE_URL;assert(mine);assert.equal(hash(await own(mine)),process.env.OWN_STORAGE_PROBE_SHA256);
  if(phase==='source-final'){const other=process.env.OTHER_STORAGE_PROBE_URL;assert(other);assert.notEqual(validate(mine).hostname,validate(other).hostname);result.foreignRead=await denied(other);result.credentialsIndependent=true;}
  await del(mine);result.temporaryFixtureDeleted=true;
  if(phase==='target-cleanup'){const objects=await list({limit:1});assert.equal(objects.blobs.length,0);result.rootInventoryEmpty=true;}
 }
 result.PASS=true;console.log(JSON.stringify(result));
 await fs.mkdir('public',{recursive:true});await fs.writeFile('public/index.html','<!doctype html><html><title>Readiness evidence</title><p>Readiness verification only. No application or Production deployment.</p></html>');
})().catch(error=>{console.error(JSON.stringify({event:'storage_isolation_probe_failed',phase:process.env.STORAGE_PROBE_PHASE,errorType:error.name,code:error.code??null}));process.exitCode=1});
