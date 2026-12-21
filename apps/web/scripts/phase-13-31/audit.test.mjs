import {expect,it} from 'vitest';
import {mode,query,report,day,req,post,credit,back} from '../phase-13-20/audit.test.mjs';

const before=mode.includes('_before_');
async function journal(id,doc,amount,lines,posted=true) {
  await query("insert into journal_entries(id,agency_id,entry_number,date,source,source_id,total_debit_halalas,total_credit_halalas,is_posted) values($1,'aa',$1,$2,'invoice',$3,$4,$4,$5)",[id,day,doc,amount,posted]);
  for(const [code,value] of Object.entries(lines)){
    if(value)await query("insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas) values($1,'aa',$2,$3,$4,$5)",[id+code,id,code,Math.max(-value,0),Math.max(value,0)]);
  }
}
async function sale(id,{prior=0,immediate=false,posted=true,tax=0,items=null,cost=0,paid=0}={}){
  const gross=10000+tax;
  await query("insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,paid_halalas) values ($1,'aa',$1,'package',$2,$3)",[id,gross,paid]);
  await journal('j-'+id,id,gross+cost,{'2000':cost,'5000':-cost,'1120':-gross,[immediate?'4100':'3201']:10000,'2200':tax},posted);
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,booking_id,issue_date,subtotal_halalas,vat_halalas,
   total_halalas,paid_halalas,credited_halalas,cancelled_halalas,deferred_until,journal_entry_id,is_e_invoice,items)
   values($1,'aa',$1,'388','partial',$1,$2,10000,$3,$4,$5,$6,$6,$7,$8,$9,$10)`,
   [id,day,tax,gross,paid,prior,immediate?null:day,'j-'+id,!!tax,JSON.stringify(items)]);
}
async function previous(id,amount,net=3000,cost=0){
  await journal('p-'+id,'note-'+id,amount+cost,{'2000':-cost,'5000':cost,'3201':-amount,'1120':amount});
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,original_invoice_id,
    subtotal_halalas,vat_halalas,total_halalas,journal_entry_id)
    values($1,'aa',$1,'381','issued',$2,$3,$4,0,3000,$5)`,['note-'+id,day,id,net,'p-'+id]);
}
const snapshot=async id=>(await query(`select revenue_recognized_at as marker,credited_halalas::int credited,
 cancelled_halalas::int cancelled,paid_halalas::int paid,
 (select count(*)::int from invoices where original_invoice_id=$1) notes,
 (select coalesce(sum(l.credit_halalas),0)::int from journal_entries e join journal_lines l on e.id=l.entry_id
  where e.source_id=$1 and e.is_posted and l.account_code='4100') released
 from invoices where id=$1`,[id]))[0];

for(const kind of ['recognize','credit','refund']){
  it('checks a balanced but understated prior reversal before '+kind,async()=>{
    await sale(kind,{prior:3000,paid:kind==='refund'?4000:0});
    await previous(kind,1000);
    const start=await snapshot(kind);
    const res=kind==='recognize'?await post(kind):kind==='credit'?await credit(kind,1000):await back(kind,1000,'prior-key');
    const end=await snapshot(kind);
    report[kind]={status:res.status,start,end};
    if(!before){expect(res.status).toBe(409);expect(end).toEqual(start)}
    else if(kind==='recognize')expect(end.released).toBe(9000);
  });
}
it('checks an unposted immediate journal before a first credit',async()=>{
  await sale('draft',{immediate:true,posted:false});
  const res=await credit('draft',1000);
  report.draft={status:res.status,end:await snapshot('draft')};
  expect(res.status).toBe(before?200:409);
});
const standard={description:'S',quantity:1,unitPriceHalalas:10000,vatHalalas:750,totalHalalas:10750,vatCategory:'S'};
async function taxCredit(id,net=10000,tax=750){
  return req((await import('@/app/api/invoices/credit-note/route')).POST,
    {originalInvoiceId:id,reason:'test',subtotalHalalas:net,vatHalalas:tax,idempotencyKey:'key-'+id});
}
it('rejects a blended line incorrectly labelled entirely standard rated',async()=>{
  await sale('blend',{tax:750,items:[standard]});
  const res=await taxCredit('blend');
  report.blend={status:res.status,end:await snapshot('blend')};
  expect(res.status).toBe(before?200:422);
});
it('keeps the standard and outside-scope portions of an accurately split credit',async()=>{
  await sale('split',{tax:750,items:[{...standard,unitPriceHalalas:5000,totalHalalas:5750},
    {...standard,description:'O',vatCategory:'O',unitPriceHalalas:5000,totalHalalas:5000,vatHalalas:0}]});
  const res=await taxCredit('split');
  expect(res.status,JSON.stringify(res.body)).toBe(200);
  const [doc]=await query("select items,vat_halalas::int vat from invoices where original_invoice_id='split'");
  expect(doc.items.map(i=>[i.vatCategory,i.totalHalalas,i.vatHalalas])).toEqual([['S',5750,750],['O',5000,0]]);
  report.split=doc;
});
it('releases the correct residual for a fully reconciled prior note',async()=>{
  await sale('valid',{prior:3000});
  await previous('valid',3000);
  expect((await post('valid')).status).toBe(200);
  report.valid=await snapshot('valid');
  expect(report.valid.released).toBe(7000);
});
if(!before){
  it('rejects an inconsistent note subtotal even with correct settlement',async()=>{
    await sale('badnet',{prior:3000});
    await previous('badnet',3000,3100);
    const start=await snapshot('badnet');
    expect((await post('badnet')).status).toBe(409);
    expect(await snapshot('badnet')).toEqual(start);
  });
  it('separates cost of sale from the settlement amount',async()=>{
    await sale('cost',{prior:3000,cost:5000});
    await previous('cost',3000,3000,1500);
    expect((await post('cost')).status).toBe(200);
    expect((await snapshot('cost')).released).toBe(7000);
  });
  for(const posted of [true,false])it('checks posting before refund, posted='+posted,async()=>{
    const id=posted?'paid':'unposted';
    await sale(id,{immediate:true,posted,paid:4000});
    const start=await snapshot(id);
    const res=await back(id,1000,'refund-'+id);
    expect(res.status,JSON.stringify(res.body)).toBe(posted?200:409);
    if(!posted)expect(await snapshot(id)).toEqual(start);
  });
}
