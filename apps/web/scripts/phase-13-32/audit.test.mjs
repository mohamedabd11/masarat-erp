import {expect,it} from 'vitest';
import {mode,query,report,day,req,back} from '../phase-13-20/audit.test.mjs';

const before=mode.includes('_before_');
const item={description:'standard',quantity:1,unitPriceHalalas:10000,vatHalalas:1500,totalHalalas:11500,vatCategory:'S'};
async function sale(id,{tax=0,items=null,link=false,source=false,other=false,paid=false,net=10000}){
  const total=10000+tax;
  await query("insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,paid_halalas) values ($1,'aa',$1,'package',$2,$3)",[id,total,paid?total:0]);
  if(link||source){
    const agency=other?'bb':'aa';
    await query("insert into journal_entries(id,agency_id,entry_number,date,source,source_id,total_debit_halalas,total_credit_halalas,is_posted) values($1,$2,$1,$3,'invoice',$4,$5,$5,true)",['j-'+id,agency,day,id,total]);
    const lines=source?{'4000':3000,'2000':7000}:{'4100':10000};
    for(const [code,n] of Object.entries({...lines,'1120':-total,'2200':tax})){
      if(n)await query('insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas) values($1,$2,$3,$4,$5,$6)',[id+code,agency,'j-'+id,code,Math.max(-n,0),Math.max(n,0)]);
    }
  }
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,booking_id,issue_date,subtotal_halalas,vat_halalas,
   total_halalas,paid_halalas,journal_entry_id,is_e_invoice,items)
   values($1,'aa',$1,'388',$2,$1,$3,$4,$5,$6,$7,$8,$9,$10)`,
   [id,paid?'paid':'issued',day,net,tax,total,paid?total:0,link?'j-'+id:null,!!tax,items===null?null:JSON.stringify(items)]);
}
async function state(id){
  return (await query(`select credited_halalas::int credited,cancelled_halalas::int cancelled,paid_halalas::int paid,
   (select count(*)::int from invoices where original_invoice_id=$1) notes,
   (select count(*)::int from payments where invoice_id=$1) cash,
   (select count(*)::int from journal_entries where agency_id='aa') postings,
   (select count(*)::int from idempotency_keys where agency_id='aa') keys
   from invoices where id=$1`,[id]))[0];
}
const wrong=[{...item,vatCategory:'O',unitPriceHalalas:1,totalHalalas:1,vatHalalas:0}];
const cases=[
  ['lost-credit',{source:true},409],
  ['lost-refund',{source:true,paid:true},409],
  ['bad-net',{net:9999},409],
  ['no-items-mixed',{tax:750,link:true},422],
  ['damaged-credit',{tax:1500,link:true,items:[{description:'lost'}]},422],
  ['damaged-refund',{tax:1500,link:true,items:[{description:'lost'}],paid:true},422],
  ['injected',{tax:1500,link:true,submitted:wrong},422],
  ['no-link',{},200],
  ['orphan-prior',{},409],
  ['one-hal', {tax:1499,link:true,submitted:[]},200],
  ['two-hal', {tax:1498,link:true},422],
  ['bad-qty', {tax:1500,link:true,items:[{...item,quantity:0}]},422],
  ['bad-code', {tax:1500,link:true,items:[{...item,vatCategory:123}]},422],
  ['other-agency',{source:true,other:true},200],
  ['empty-valid',{tax:1500,link:true,items:[]},200],
  ['absent-valid',{tax:1500,link:true},200],
  ['source-wins',{tax:1500,link:true,items:[item],submitted:wrong},200],
];
for(const [id,options,target] of cases)it(id,async()=>{
  await sale(id,options);
  if(id==='orphan-prior')await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,
    subtotal_halalas,total_halalas,original_invoice_id) values('prior','aa','prior','381','issued',$1,1000,1000,$2)`,[day,id]);
  const start=await state(id);
  const res=options.paid?await back(id,10000+(options.tax||0),'key-'+id)
    :await req((await import('@/app/api/invoices/credit-note/route')).POST,{
      originalInvoiceId:id,reason:'test',subtotalHalalas:10000,vatHalalas:options.tax||0,
      idempotencyKey:'key-'+id,items:options.submitted});
  const end=await state(id);
  const [note]=await query(`select n.items,n.total_halalas::int gross,n.vat_halalas::int vat,
    (select coalesce(sum(debit_halalas),0)::int from journal_lines l where l.entry_id=n.journal_entry_id and l.account_code='2000') supplier
    from invoices n where original_invoice_id=$1`,[id]);
  report[id]={status:res.status,start,end,note,error:res.body?.error};
  if(before){
    if(['lost-credit','lost-refund'].includes(id))expect(note.supplier).toBe(0);
    if(id==='injected')expect(note.items[0].totalHalalas).toBe(1);
    expect(res.status).toBe(id==='bad-net'?409:200);
    return;
  }
  expect(res.status,JSON.stringify(res.body)).toBe(target);
  if(target!==200)expect(end).toEqual(start);
  else {
    expect(end.notes).toBe(1);
    expect(note.gross).toBe(10000+(options.tax||0));
    if(id==='source-wins')expect(note.items[0].vatCategory).toBe('S');
  }
});
