const assert=require('node:assert/strict'),fs=require('node:fs'),{createRequire}=require('node:module');
const {Pool}=createRequire('/workspace/masarat-1339/apps/web/package.json')('pg');
const role=process.argv[2];assert(['limited','owner'].includes(role));
const base='http://127.0.0.1:31339',token='synthetic-aa-owner';
const pool=new Pool({database:'masarat1339_'+role+'_http',host:'/workspace/audit1339/socket',port:55441,user:'auditowner'});
const q=async(s,args=[])=>(await pool.query(s,args)).rows;
const report={role,cases:[],invalid:[]};let number=0;
async function call(path,body,auth=token,raw=false){const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth,'X-Forwarded-For':'192.0.2.'+number},body:raw?body:JSON.stringify(body)});return {status:r.status,body:await r.json()};}
const state=async()=>(await q(`select (select count(*)::int from invoices) docs,(select count(*)::int from journal_entries) journals,
 (select count(*)::int from idempotency_keys) keys,(select coalesce(sum(current_value),0)::int from agency_counters) counters,
 (select coalesce(sum(credited_halalas),0)::int from invoices) credited,(select count(*)::int from audit_log) audits`))[0];
async function test(name,fn){number++;try{await fn();report.cases.push(name);console.log('PASS '+name);}catch(e){report.errors??=[];report.errors.push({name,error:e.message});console.log('FAIL '+name+' '+e.message);}}
const debit=(key=crypto.randomUUID())=>({idempotencyKey:key,reason:'Additional charge',buyerNameAr:'Synthetic',lines:[{descriptionAr:'Fee',quantity:1,unitPriceHalalas:1000}]});
const credit=(key=crypto.randomUUID())=>({idempotencyKey:key,reason:'Adjustment',buyerNameAr:'Synthetic',subtotalHalalas:1000,vatHalalas:150});
const route=kind=>'/api/invoices/'+kind+'-note';
async function original(auth=token){
 await q("update agencies set vat_rate=15 where id=any($1::text[])",[['aa','bb']]);
 const body={idempotencyKey:crypto.randomUUID(),buyerNameAr:'Original',lines:[{descriptionAr:'Room',quantity:1,unitPriceHalalas:10000}]};
 const r=await call('/api/invoices/create-direct',body,auth);assert.equal(r.status,200,JSON.stringify(r));return r.body.id;
}
async function document(id){return (await q('select type,subtotal_halalas::int net,vat_halalas::int vat,total_halalas::int gross,original_invoice_id original from invoices where id=$1',[id]))[0];}
async function main(){
 let ready=false;
 for(let n=0;n<120;n++){try{const r=await fetch(base+'/api/settings');if(r.status===401&&r.headers.get('x-masarat-test-fixture')==='isolated-13.39:masarat1339_'+role+'_http'){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,1000));}
 assert(ready,'Fixture identity not verified');
 for(const kind of ['credit','debit']){
  await test(kind+' rejects malformed JSON without financial writes',async()=>{
   const before=await state(),r=await call(route(kind),'{',token,true);report.invalid.push({kind,case:'json',status:r.status});assert.equal(r.status,400);assert.deepEqual(await state(),before);
  });
  await test(kind+' rejects invalid optional text without financial writes',async()=>{
   const before=await state(),statuses=[];
   for(const field of ['buyerNameAr','notes','customerId','originalInvoiceId']){
    const body=kind==='credit'?credit():debit();body[field]={invalid:true};statuses.push((await call(route(kind),body)).status);
   }
   report.invalid.push({kind,case:'text',statuses,before,after:await state()});assert.deepEqual(statuses,[400,400,400,400]);assert.deepEqual(await state(),before);
  });
 }
 for(const kind of ['credit','debit']){
  await test(kind+' rejects invalid envelopes, reasons and amounts before claiming a key',async()=>{
   const before=await state();for(const bad of [null,[],false])assert.equal((await call(route(kind),bad)).status,400);
   const invalid=kind==='credit'?credit():debit();invalid.reason=7;assert.equal((await call(route(kind),invalid)).status,400);
   const fraction=kind==='credit'?credit():debit();if(kind==='credit')fraction.subtotalHalalas=1.5;else fraction.lines[0].quantity=1.5;
   assert.equal((await call(route(kind),fraction)).status,400);assert.deepEqual(await state(),before);
  });
  await test(kind+' accepts nullable legacy fields and replays the unchanged request',async()=>{
   const body=kind==='credit'?credit():debit();Object.assign(body,{originalInvoiceId:null,customerId:null,buyerNameAr:null,notes:null});
   const first=await call(route(kind),body);assert.equal(first.status,200,JSON.stringify(first));const before=await state();
   const again=await call(route(kind),body);assert.equal(again.status,200);assert.equal(again.body.invoiceId,first.body.invoiceId);assert.deepEqual(await state(),before);
   assert.equal((await call(route(kind),{...body,reason:'Changed'})).status,409);assert.deepEqual(await state(),before);
   const doc=await document(first.body.invoiceId);assert.equal(doc.gross,kind==='credit'?1150:1000);
  });
  await test(kind+' retains original VAT after agency settings change',async()=>{
   const id=await original();await q("update agencies set vat_rate=5 where id='aa'");
   const body={...(kind==='credit'?credit():debit()),originalInvoiceId:id};
   const r=await call(route(kind),body);assert.equal(r.status,200,JSON.stringify(r));
   const doc=await document(r.body.invoiceId);assert.deepEqual(doc,{type:kind==='credit'?'381':'383',net:1000,vat:150,gross:1150,original:id});
   report.linked??=[];report.linked.push({kind,...doc});
   const before=await state();const replay=await call(route(kind),body);assert.equal(replay.body.invoiceId,r.body.invoiceId);assert.deepEqual(await state(),before);
  });
  await test(kind+' rejects another agency original and mismatched customer',async()=>{
   const foreign=await original('synthetic-bb-owner'),own=await original();const before=await state();
   const b=kind==='credit'?credit():debit();assert.equal((await call(route(kind),{...b,originalInvoiceId:foreign})).status,404);
   assert.equal((await call(route(kind),{...b,originalInvoiceId:own,customerId:'customer-bb'})).status,422);assert.deepEqual(await state(),before);
  });
  await test(kind+' serializes competing notes at the original invoice cap',async()=>{
   const id=await original(),before=await state();
   const bodies=[0,1].map(()=>{
    const b={...(kind==='credit'?credit():debit()),originalInvoiceId:id};
    if(kind==='credit'){b.subtotalHalalas=6000;b.vatHalalas=900;}else b.lines[0].unitPriceHalalas=6000;
    return b;
   });
   const results=await Promise.all(bodies.map(b=>call(route(kind),b)));const statuses=results.map(r=>r.status).sort();assert.deepEqual(statuses,[200,422]);
   const after=await state();assert.equal(after.docs,before.docs+1);assert.equal(after.journals,before.journals+1);
   const [sums]=await q("select sum(total_halalas)::int gross from invoices where original_invoice_id=$1 and type=$2",[id,kind==='credit'?'381':'383']);assert.equal(sums.gross,6900);
   const [source]=await q('select credited_halalas::int credited,cancelled_halalas::int cancelled from invoices where id=$1',[id]);
   assert.equal(source.credited,kind==='credit'?6900:0);report.races??=[];report.races.push({kind,statuses,gross:sums.gross,...source});
  });
  await test(kind+' rejects viewer and disabled user before mutation',async()=>{
   const before=await state();for(const auth of ['synthetic-aa-viewer','synthetic-aa-disabled'])assert.equal((await call(route(kind),kind==='credit'?credit():debit(),auth)).status,403);
   assert.deepEqual(await state(),before);
  });
 }
 report.summary=await state();
 fs.writeFileSync('/workspace/audit1339/logs/http-'+role+'.json',JSON.stringify(report,null,2));assert(!report.errors?.length,JSON.stringify(report.errors));
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>pool.end());
