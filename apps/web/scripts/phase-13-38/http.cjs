const assert=require('node:assert/strict');
const {createRequire}=require('node:module');const fs=require('node:fs');
const app=createRequire('/workspace/masarat-1338/apps/web/package.json');
const {Pool}=app('pg'),{chromium}=app('@playwright/test');
const role=process.argv[2];assert(['limited','owner'].includes(role));
const base='http://127.0.0.1:31338',path='/api/invoices/create-direct';
const pool=new Pool({database:'masarat1338_'+role+'_http',host:'/workspace/audit1338/socket',port:55440,user:'auditowner'});
const query=async(text,args=[])=>(await pool.query(text,args)).rows;
let caseNumber=0;const report={role,cases:[]};
const token='synthetic-aa-owner';
async function call(route,body,headers={},auth=token,method='POST'){
 const res=await fetch(base+route,{method,headers:{'Content-Type':'application/json','X-Forwarded-For':'192.0.2.'+caseNumber,...(auth?{Authorization:'Bearer '+auth}:{}),...headers},...(body!==undefined?{body:JSON.stringify(body)}:{})});
 return {status:res.status,body:await res.json(),headers:Object.fromEntries(res.headers)};
}
const draft=(name,key=crypto.randomUUID())=>({idempotencyKey:key,buyerNameAr:name,expectedVat:{isVatRegistered:true,vatRate:15},lines:[{descriptionAr:'Room',serviceType:'hotel',quantity:2,unitPriceHalalas:10000}]});
async function post(body,auth=token){const prep=await call(path,{request:body},{'X-Masarat-Delivery':'prepare'},auth);assert.equal(prep.status,200,JSON.stringify(prep));return call(path,body,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':prep.body.generation},auth);}
const acknowledge=(receipt,auth=token)=>call(path,{receipt},{'X-Masarat-Delivery':'ack'},auth);
const counts=async()=>(await query('select (select count(*)::int from invoices) docs,(select count(*)::int from journal_entries) journals'))[0];
async function test(name,run){caseNumber++;await run();report.cases.push(name);console.log('PASS '+name);}
async function main(){
 let ready=false;
 for(let n=0;n<120;n++){
  try{const r=await fetch(base+'/api/settings');if(r.status===401&&r.headers.get('x-masarat-test-fixture')==='isolated-13.38:masarat1338_'+role+'_http'){ready=true;break;}if(r.status>=500)throw Error('Server status '+r.status);}catch{}
  await new Promise(r=>setTimeout(r,1000));
 }
 assert(ready,'Next.js did not become ready with an anonymous 401');
 await test('actual HTTP authorization rejects absent and invalid tokens',async()=>{
  const before=await counts();
  for(const auth of [null,'not-a-test-token']){
   assert.equal((await call('/api/settings',undefined,{},auth,'GET')).status,401);
   assert.equal((await call(path,draft('Denied'),{},auth)).status,401);
  }assert.deepEqual(await counts(),before);
 });
 await test('actual account and role checks reject viewer, disabled user and suspended agency',async()=>{
  const before=await counts();
  for(const auth of ['synthetic-aa-viewer','synthetic-aa-disabled','synthetic-cc-owner'])assert.equal((await call(path,draft('Denied'),{},auth)).status,403);
  assert.deepEqual(await counts(),before);
 });
 await test('settings reads remain scoped to token agency over HTTP',async()=>{
  for(const [auth,id] of [[token,'aa'],['synthetic-bb-owner','bb']]){
   const r=await call('/api/settings',undefined,{},auth,'GET');assert.equal(r.status,200);assert.equal(r.body.agency.id,id);assert(r.body.users.every(u=>u.agencyId===id));
   assert.equal(r.body.agency.zatcaPrivateKey,undefined);
  }
 });
 await test('invalid JSON and malformed buyer bodies return client errors without financial writes',async()=>{
  const before=await counts(),b=draft('Body validation');
  const statuses=[];
  for(const body of [null,{...b,buyerNameAr:7},[],{...b,lines:null}])statuses.push((await call(path,body)).status);
  const malformed=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'X-Forwarded-For':'192.0.2.'+caseNumber},body:'{'});
  statuses.push(malformed.status);console.log('BODY_VALIDATION '+JSON.stringify(statuses));
  assert.deepEqual(statuses,[400,400,400,400,400]);assert.deepEqual(await counts(),before);
 });
 await test('real prepare, posting, replay and acknowledgement survive HTTP serialization',async()=>{
  const before=await counts(),body=draft('HTTP normal');
  const r=await post(body);assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.zatcaStatus,'skipped');
  assert.match(r.body.receipt,/^[a-f0-9]{64}\.[a-f0-9]{64}$/);
  const replay=await post(body);assert.equal(replay.status,200);assert.equal(replay.body.id,r.body.id);assert.equal(replay.body.recovered,true);
  assert.equal((await call(path,{receipt:r.body.receipt},{'X-Masarat-Delivery':'ack'})).status,200);
  assert.equal((await counts()).docs,before.docs+1);
 });
 await test('same operation key is isolated between two agencies',async()=>{
  const before=await counts(),body=draft('Shared key across agencies','agency-scope');
  const a=await post(body),b=await post(body,'synthetic-bb-owner');assert.equal(a.status,200);assert.equal(b.status,200);assert.notEqual(a.body.id,b.body.id);
  const rows=await query('select agency_id from invoices where id=any($1::text[]) order by agency_id',[[a.body.id,b.body.id]]);assert.deepEqual(rows,[{agency_id:'aa'},{agency_id:'bb'}]);
  const pending=async()=>Number((await query("select count(*)::int n from idempotency_keys where id like 'delivery:v1:%' and result is not null"))[0].n);
  const unconfirmed=await pending();assert.equal((await acknowledge(a.body.receipt,'synthetic-bb-owner')).status,200);assert.equal(await pending(),unconfirmed);
  assert.equal((await acknowledge(a.body.receipt)).status,200);assert.equal((await acknowledge(b.body.receipt,'synthetic-bb-owner')).status,200);
  assert.equal((await counts()).docs,before.docs+2);
 });
 await test('foreign customer and fractional quantity cannot write through HTTP',async()=>{
  const before=await counts();assert.equal((await post({...draft('Foreign'),customerId:'customer-bb'})).status,404);
  const body=draft('Fraction');body.lines[0].quantity=1.5;assert.equal((await post(body)).status,400);assert.deepEqual(await counts(),before);
 });
 await test('a second owner in the same agency cannot hijack a completed key',async()=>{
  const before=await counts(),body=draft('Actor scope');const first=await post(body);assert.equal(first.status,200);
  const peer=await post(body,'synthetic-aa-peer');assert.equal(peer.status,409);
  assert.equal((await acknowledge(first.body.receipt)).status,200);assert.equal((await counts()).docs,before.docs+1);
 });
 await test('development rate limiter enforces twenty attempts over actual HTTP',async()=>{
  const before=await counts();for(let n=0;n<20;n++)assert.equal((await call(path,{})).status,400);
  const r=await call(path,{});assert.equal(r.status,429);assert.deepEqual(await counts(),before);
 });
 const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 try{for(const lang of ['ar','en'])for(const scenario of ['normal','vat-change','lost-response']){
  await test('browser '+lang+' '+scenario+' over real HTTP',async()=>{
   await query("update agencies set vat_rate=15 where id='aa'");
   const before=await counts(),page=await browser.newPage();page.setDefaultTimeout(20000);const events=[],dialogs=[];let lose=scenario==='lost-response';
   page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
   try{
    await page.setExtraHTTPHeaders({'X-Forwarded-For':'192.0.2.'+caseNumber});
    await page.route('**/*',async route=>{
      const req=route.request();if(new URL(req.url()).origin!==base)return route.abort();
      if(!req.url().endsWith(path))return route.continue();
      const protocol=req.headers()['x-masarat-delivery'];
      const response=await route.fetch();const body=await response.json();events.push({protocol,status:response.status(),body:JSON.parse(req.postData()??'{}'),result:body});
      if(lose&&protocol==='v2'&&response.status()===200){lose=false;return route.abort('failed');}
      return route.fulfill({response});
    });
    await page.goto(base+'/'+lang);
    await page.locator('input[placeholder*="للعميل"],input[placeholder*="customer"]').fill('HTTP '+lang+' '+scenario);
    await page.locator('input[placeholder*="تذكرة"],input[placeholder*="Flight ticket"]').fill('Room');
    await page.locator('input[min="0"]').fill('100');await page.locator('input[min="1"]').fill('2');
    await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);
    if(scenario==='vat-change')await query("update agencies set vat_rate=5 where id='aa'");
    await page.locator('button[type=submit]').click();
    if(scenario!=='normal'){
      await page.locator('div.border-red-200').waitFor();await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);
      assert.equal((await counts()).docs,before.docs+(scenario==='lost-response'?1:0));
      await page.locator('button[type=submit]').click();
    }
    await page.waitForFunction(()=>!!window.__done);const done=await page.evaluate(()=>window.__done);
    assert.equal((await counts()).docs,before.docs+1);
    const posts=events.filter(e=>e.protocol==='v2'),acks=events.filter(e=>e.protocol==='ack');assert.equal(acks.length,1);
    if(scenario==='lost-response'){
      assert.deepEqual(posts.map(e=>e.status),[200,200]);assert.deepEqual(posts[0].body,posts[1].body);assert.equal(posts[1].result.recovered,true);assert(dialogs[0].includes(done.number));
    }else if(scenario==='vat-change'){
      assert.deepEqual(posts.map(e=>e.status),[409,200]);assert.equal(posts[0].result.code,'VAT_SETTINGS_CHANGED');assert.notEqual(posts[0].body.idempotencyKey,posts[1].body.idempotencyKey);
    }else assert.deepEqual(posts.map(e=>e.status),[200]);
    const [doc]=await query('select total_halalas::int gross from invoices where id=$1',[done.id]);assert.equal(doc.gross,scenario==='vat-change'?21000:23000);
    report.browser??=[];report.browser.push({lang,scenario,id:done.id,events:events.map(e=>({protocol:e.protocol,status:e.status,recovered:e.result.recovered??false}))});
   }finally{await page.close();}
  });
 }}finally{await browser.close();}
 report.summary=await counts();fs.writeFileSync('/workspace/audit1338/logs/http-'+role+'.json',JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>pool.end());
