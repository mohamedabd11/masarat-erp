import {it,expect,beforeAll} from 'vitest';
import {setTimeout as sleep} from 'node:timers/promises';
import {pool,day,req,query,report} from '../phase-13-20/audit.test.mjs';
let cancel,patch,line,issue,direct,debit;
beforeAll(async()=>{
  cancel=(await import('@/app/api/bookings/[id]/lines/[lineId]/route')).PATCH;
  patch=(await import('@/app/api/bookings/[id]/route')).PATCH;
  line=(await import('@/app/api/bookings/[id]/lines/route')).POST;
  issue=(await import('@/app/api/invoices/create/route')).POST;
  direct=(await import('@/app/api/invoices/create-direct/route')).POST;
  debit=(await import('@/app/api/invoices/debit-note/route')).POST;
  await query("update agencies set is_vat_registered=true,vat_rate=15,vat_number='300000000000003' where id='aa'");
});
const seed=id=>query("insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,status) values ($1,'aa',$1,'hotel',0,'confirmed')",[id]);
const add=(id,price=10000)=>req(r=>line(r,{params:{id}}),{description:'fixture',quantity:1,serviceType:'hotel',
  unitPriceExclVatHalalas:price,unitCostHalalas:0,revenueModel:'principal',vatCategory:'S'});
async function waitForLocks(pattern,n){
 for(let i=0;i<150;i++){
  const [r]=await query("select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and query ilike $1",[pattern]);
  if(r.n>=n)return r.n;
  await sleep(20);
 }
 return 0;
}
const read=async id=>(await query(`select b.total_price_halalas::int booking,
  (select count(*)::int from booking_lines where booking_id=b.id) lines,
  (select sum(total_price_excl_vat_halalas+vat_halalas)::int from booking_lines where booking_id=b.id and status='active') gross,
  (select sum(total_halalas)::int from invoices where booking_id=b.id) invoiced,
  (select sum(l.debit_halalas-l.credit_halalas)::int from journal_lines l join invoices i on i.journal_entry_id=l.entry_id
    where i.booking_id=b.id and l.account_code='1120') ar
 from bookings b where id=$1`,[id]))[0];

// Hold just this booking until both real requests queue on it in known order.
async function race(id,first,second){
 const w=await pool.connect(),jobs=[],blocked=[];
 try{
  await w.query('begin');
  await w.query('select id from bookings where id=$1 for update',[id]);
  for(const start of [first,second]){
   jobs.push(start());
   blocked.push(await waitForLocks('select %bookings%for update%',jobs.length));
  }
 }finally{await w.query('rollback');w.release()}
 const status=(await Promise.all(jobs)).map(r=>r.status);
 const result={id,blocked,status,...await read(id)};
 (report.races??=[]).push(result);
 expect(blocked).toEqual([1,2]);
 return result;
}
// Independent synthetic clients keep each scenario within the real request limit.
const bill=id=>req(r=>{
 r.headers.set('x-real-ip',id.startsWith('race-pair-')?'192.0.2.2':'192.0.2.1');
 return issue(r);
},{bookingId:id,idempotencyKey:id});
const drop=(id,lineId)=>req(r=>cancel(r,{params:{id,lineId}}),{action:'cancel'});
const close=id=>req(r=>patch(r,{params:{id}}),{status:'cancelled'});

for(const change of ['add','drop','close']){
 for(const issueFirst of [true,false]){
  it('serializes '+change+' with issuance, issue first='+issueFirst,async()=>{
   for(let k=0;k<3;k++){
    const id='race-'+change+'-'+issueFirst+'-'+k;
    await seed(id);
    expect((await add(id)).status).toBe(200);
    const extra=change==='drop' ? (await add(id,2000)).body.id : null;
    const edit=()=>change==='add'?add(id,2000):change==='drop'?drop(id,extra):close(id);
    const post=()=>bill(id);
    const result=await race(id,issueFirst?post:edit,issueFirst?edit:post);
    if(!issueFirst && change==='close'){
     expect(result).toMatchObject({status:[200,400],gross:null,ar:null,invoiced:null});
     expect((await add(id)).status).toBe(422);
    }else{
     const gross=(change==='drop' && issueFirst)||(change==='add' && !issueFirst)?13800:11500;
     expect(result).toMatchObject({status:issueFirst?[200,422]:[200,200],booking:gross,gross,invoiced:gross,ar:gross});
     expect((await add(id)).status).toBe(422);
    }
   }
  });
 }
}
it('preserves both additions and allows only one cancellation of the same line',async()=>{
 for(let k=0;k<3;k++){
  const id='race-pair-'+k;
  await seed(id);
  expect(await race(id,()=>add(id),()=>add(id))).toMatchObject({status:[200,200],lines:2,gross:23000,booking:23000});
  const [a,b]=await query('select id from booking_lines where booking_id=$1',[id]);
  const once=()=>drop(id,a.id);
  expect(await race(id,once,once)).toMatchObject({status:[200,400],gross:11500,booking:11500});
  expect((await drop(id,b.id)).status).toBe(200);
  expect(await read(id)).toMatchObject({gross:null,booking:0});
  expect((await bill(id)).status).toBe(422);
  expect((await read(id)).invoiced).toBeNull();
 }
});
const counts=async()=>(await query(`select (select count(*) from invoices) invoices,
 (select count(*) from journal_entries) entries,(select count(*) from idempotency_keys) keys`))[0];
it('rejects invalid direct quantities before reserving a key or posting',async()=>{
 report.qty=[];
 const before=await counts();
 const submit=quantity=>req(direct,{buyerNameAr:'Test',idempotencyKey:'qty-check',
  lines:[{descriptionAr:'Test',quantity,unitPriceHalalas:10000}]});
 for(const quantity of [0,-2,1.5,'2',null,undefined,true,2**53,Number.MAX_SAFE_INTEGER]){
  const r=await submit(quantity);
  report.qty.push({quantity,status:r.status});
  expect(r.status).toBe(400);
 }
 expect(await counts()).toEqual(before);
 const r=await submit(2);
 expect(r.status).toBe(200);
 const [row]=await query(`select (items->0->>'quantity')::numeric::float stored,total_halalas::int gross, vat_halalas::int vat,
   (select sum(debit_halalas)::int from journal_lines where entry_id=i.journal_entry_id and account_code='1120') ar
   from invoices i where id=$1`,[r.body.id??r.body.invoiceId]);
 report.qty.push({quantity:2,status:r.status,...row});
 expect(row).toEqual({stored:2,gross:23000,vat:3000,ar:23000});
});
it('rejects mixed rates with and without nominal rates and preserves a uniform historical rate',async()=>{
 report.debits=[];
 const supply=rate=>({description:'A',quantity:1,unitPriceHalalas:10000,vatCategory:'S',
   vatRateBps:rate,vatHalalas:rate,totalHalalas:10000+rate});
 const exempt={...supply(0),vatCategory:'E',exemptionReason:'VATEX-SA-29'};
 for(const e of [true,false]){
  for(const kind of ['mixed','rates','implicit','uniform']){
   const id=kind+'-'+e;
   const items=[supply(kind==='uniform'?500:1500),kind==='mixed'?exempt:supply(500)];
   if(kind==='implicit')for(const item of items)delete item.vatRateBps;
   const tax=items.reduce((s,i)=>s+i.vatHalalas,0);
   await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,subtotal_halalas,vat_halalas,total_halalas,
        is_e_invoice,items) values($1,'aa',$1,'388','issued',$2,20000,$3,$4,$5,$6)`,[id,day,tax,20000+tax,e,JSON.stringify(items)]);
   const before=await counts();
   const r=await req(debit,{originalInvoiceId:id,idempotencyKey:id,reason:'fixture',lines:[{descriptionAr:'fee',quantity:1,unitPriceHalalas:10000}]});
   const [row]=await query(`select total_halalas::int gross,vat_halalas::int vat,
     (select sum(credit_halalas)::int from journal_lines where entry_id=i.journal_entry_id and account_code='2200') tax_gl
     from invoices i where original_invoice_id=$1`,[id]);
   report.debits.push({id,status:r.status,...row});
   if(kind==='uniform'){
    expect(r.status).toBe(200);
    expect(row).toEqual({gross:10500,vat:500,tax_gl:500});
   }else{
    expect(r.status).toBe(422);
    expect(row).toBeUndefined();
    expect(await counts()).toEqual(before);
   }
  }
 }
});
