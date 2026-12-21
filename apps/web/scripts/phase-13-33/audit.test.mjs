import {it,expect,beforeAll} from 'vitest';
import {mode,day,req,query,report} from '../phase-13-20/audit.test.mjs';
const before=mode.includes('_before_');
let line,credit,debit,issue;
beforeAll(async()=>{
  line=(await import('@/app/api/bookings/[id]/lines/route')).POST;
  credit=(await import('@/app/api/invoices/credit-note/route')).POST;
  debit=(await import('@/app/api/invoices/debit-note/route')).POST;
  issue=(await import('@/app/api/invoices/create/route')).POST;
  await query("update agencies set is_vat_registered=true,vat_rate=15,vat_number='300000000000003' where id='aa'");
});
const seed=id=>query("insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,status) values ($1,'aa',$1,'hotel',0,'confirmed')",[id]);
const add=(id,data)=>req(r=>line(r,{params:{id}}),{description:'fixture',quantity:1,serviceType:'hotel',
  unitPriceExclVatHalalas:10000,unitCostHalalas:8000,revenueModel:'principal',vatCategory:'S',...data});
for(const [id,data,tax] of [
  ['agent',{revenueModel:'agent'},300],['principal',{},1500],['zero',{vatCategory:'Z'},0],
  ['exempt',{vatCategory:'E'},0],['outside',{vatCategory:'O'},0],
  ['wrong-rate',{vatRateBps:500},null],['zero-taxed',{vatCategory:'Z',vatRateBps:1500},null],
  ['exempt-taxed',{vatCategory:'E',vatRateBps:1500},null],['outside-taxed',{vatCategory:'O',vatRateBps:1500},null],
  ['negative',{vatRateBps:-500},null],
]){
  it('booking line '+id,async()=>{
    await seed(id);
    const r=await add(id,data);
    const [row]=await query('select total_price_halalas::int gross,(select count(*)::int from booking_lines where booking_id=$1) lines from bookings where id=$1',[id]);
    report[id]={status:r.status,vat:r.body.vatHalalas,...row,error:r.body.error};
    if(before)return;
    expect(r.status,JSON.stringify(r.body)).toBe(tax===null?400:200);
    expect(row).toEqual(tax===null?{gross:0,lines:0}:{gross:10000+tax,lines:1});
    if(tax!==null)expect(r.body.vatHalalas).toBe(tax);
  });
}
const std={description:'S',quantity:1,unitPriceHalalas:10000,vatHalalas:1500,totalHalalas:11500,vatCategory:'S'};
const exempt={...std,description:'E',vatHalalas:0,totalHalalas:10000,vatCategory:'E',exemptionReason:'VATEX-SA-29'};
const snapshot=async()=>(await query(`select (select count(*)::int from journal_entries) postings,(select count(*)::int from invoices) docs,
  (select count(*)::int from idempotency_keys) keys`))[0];
for(const [id,items,ok] of [
 ['good',[std],true],['no-details',undefined,true],['mismatch',[exempt],false],
 ['contradiction',[{...std,vatCategory:'E'}],false],['incorrect-base',[{...std,unitPriceHalalas:1}],false],
 ['bad-code',[{...std,exemptionReason:'VATEX-SA-32'}],false],['partial',[{description:'S'}],false],
]){
 it('standalone '+id,async()=>{
   const start=await snapshot();
   const r=await req(credit,{reason:'fixture',idempotencyKey:'credit-'+id,subtotalHalalas:10000,vatHalalas:1500,items});
   const end=await snapshot();report[id]={status:r.status,start,end,error:r.body.error};
   if(before)return;
   expect(r.status,JSON.stringify(r.body)).toBe(ok?200:422);
   if(!ok)expect(end).toEqual(start);
 });
}
it('does not silently ignore declared VAT on a standalone debit',async()=>{
  const start=await snapshot();
  const r=await req(debit,{idempotencyKey:'debit-price',reason:'fixture',vatHalalas:1500,totalHalalas:11500,
    lines:[{descriptionAr:'S',unitPriceHalalas:10000,quantity:1}]});
  const end=await snapshot();
  report.debit={status:r.status,start,end,docs:await query("select total_halalas::int gross,vat_halalas::int vat from invoices where type='383'")};
  if(!before){expect(r.status).toBe(422);expect(end).toEqual(start)}
});
it('does not relabel two rates as one at issue time',async()=>{
  await seed('mixed');
  for(const rate of [500,1500])await query(`insert into booking_lines(id,agency_id,booking_id,service_type,description,revenue_model,
    unit_price_excl_vat_halalas,total_price_excl_vat_halalas,vat_category,vat_rate_bps,vat_halalas,is_legacy,status)
    values($1,'aa','mixed','hotel','room','principal',10000,10000,'S',$2::integer,$2::integer,false,'active')`,['mix'+rate,rate]);
  await query("update bookings set total_price_halalas=22000 where id='mixed'");
  const start=await snapshot();
  const r=await req(issue,{bookingId:'mixed',idempotencyKey:'issue-mixed'});
  const end=await snapshot();report.mixed={status:r.status,start,end,error:r.body.error};
  if(!before){expect(r.status).toBe(422);expect(end).toEqual(start)}
});
it('shows the nominal category rate after rounding',async()=>{
  const {buildInvoiceXml}=await import('@masarat/zatca');
  const {buildZatcaInvoiceRecord}=await import('@/lib/zatca-einvoice');
  const rates=[];
  for(const n of [1,10]){
    const vat=Math.round(n*0.15);
    const {invoice}=buildZatcaInvoiceRecord({uuid:crypto.randomUUID(),issueDateTime:new Date(day),invoiceNumber:'A1',
       sellerNameAr:'وكالة',buyerName:'عميل',vatNumber:'300000000000003',vatRatePercent:15,
       subtotalHalalas:n,vatHalalas:vat,totalHalalas:n+vat,items:[{...std,unitPriceHalalas:n,vatHalalas:vat,totalHalalas:n+vat}]});
    const xml=buildInvoiceXml(invoice,'hash');
    rates.push([...xml.matchAll(/<cbc:Percent>([\d.]+)</g)].map(m=>m[1]));
  }
  report.rates=rates;
  if(!before)expect(rates).toEqual([['15.00','15.00'],['15.00','15.00']]);
});
if(!before){
  for(const [id,items] of [['split-debit',[std,exempt]],['exempt-debit',[exempt]],['frozen-debit',[{...std,vatRateBps:500,vatHalalas:500,totalHalalas:10500}]]]){
    it(id,async()=>{
      const tax=items.reduce((s,i)=>s+i.vatHalalas,0),gross=items.reduce((s,i)=>s+i.totalHalalas,0);
      await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,subtotal_halalas,vat_halalas,total_halalas,
        is_e_invoice,items) values($1,'aa',$1,'388','issued',$2,$3,$4,$5,true,$6)`,[id,day,gross-tax,tax,gross,JSON.stringify(items)]);
      const start=await snapshot();
      const res=await req(debit,{originalInvoiceId:id,reason:'fixture',idempotencyKey:'key-'+id,
        lines:[{descriptionAr:'fee',quantity:1,unitPriceHalalas:1000}]});
      const [note]=await query("select items,vat_halalas::int vat from invoices where original_invoice_id=$1",[id]);
      report[id]={status:res.status,note,error:res.body.error};
      if(id==='split-debit'){
        expect(res.status).toBe(422);
        expect(await snapshot()).toEqual(start);
      }else{
        expect(res.status,JSON.stringify(res.body)).toBe(200);
        if(id==='exempt-debit')expect(note.items[0]).toMatchObject({vatCategory:'E',exemptionReason:'VATEX-SA-29',vatHalalas:0});
        else expect(note.items[0]).toMatchObject({vatCategory:'S',vatRateBps:500,vatHalalas:50});
      }
    });
  }
  it('retains a standard fee and outside-scope supplier through posting and linked reversal',async()=>{
    const id='roundtrip';
    await seed(id);
    expect((await add(id,{revenueModel:'agent'})).status).toBe(200);
    const result=await req(issue,{bookingId:id,idempotencyKey:'issue-rt'});
    expect(result.status,JSON.stringify(result.body)).toBe(200);
    const [doc]=await query("select id,items,total_halalas::int gross from invoices where booking_id=$1",[id]);
    expect(doc.gross).toBe(10300);
    const res=await req(credit,{originalInvoiceId:doc.id,idempotencyKey:'credit-rt',reason:'test',subtotalHalalas:10000,vatHalalas:300});
    expect(res.status,JSON.stringify(res.body)).toBe(200);
    const [note]=await query("select items,total_halalas::int gross from invoices where original_invoice_id=$1",[doc.id]);
    const amounts=i=>[i.vatCategory,i.totalHalalas,i.vatHalalas,i.vatRateBps??0];
    report.roundtrip={sale:doc.items.map(amounts),note:note.items.map(amounts)};
    expect(report.roundtrip.sale).toEqual([['O',8000,0,0],['S',2300,300,1500]]);
    expect(report.roundtrip.note).toEqual(report.roundtrip.sale);
  });
  it('keeps distinct exemption reasons and captured rates in rebuilt XML',async()=>{
    const {buildInvoiceXml}=await import('@masarat/zatca');
    const {buildZatcaInvoiceRecord,parseStoredInvoiceItems}=await import('@/lib/zatca-einvoice');
    const items=[{...std,vatRateBps:500,vatHalalas:500,totalHalalas:10500},exempt,
      ...['VATEX-SA-32','VATEX-SA-34-1'].map(exemptionReason=>({...exempt,vatCategory:'Z',exemptionReason}))];
    const {invoice}=buildZatcaInvoiceRecord({uuid:crypto.randomUUID(),issueDateTime:new Date(day),invoiceNumber:'A2',
      sellerNameAr:'وكالة',buyerName:'عميل',vatNumber:'300000000000003',vatRatePercent:15,
      subtotalHalalas:40000,vatHalalas:500,totalHalalas:40500,items:parseStoredInvoiceItems(items)});
    const xml=buildInvoiceXml(invoice,'hash');
    expect(invoice.totals.vatBreakdown).toHaveLength(4);
    expect(xml.match(/<cbc:Percent>5.00<\/cbc:Percent>/g)).toHaveLength(2);
    expect(xml).not.toContain('<cbc:Percent>15.00');
    for(const code of ['VATEX-SA-32','VATEX-SA-34-1','VATEX-SA-29']){
      expect(xml.split('<cbc:TaxExemptionReasonCode>'+code+'</cbc:TaxExemptionReasonCode>')).toHaveLength(3);
    }
    report.breakdown=invoice.totals.vatBreakdown;
  });
  it('does not take the maximum when a historical refund has two different standard rates',async()=>{
    const {adjustmentRate}=await import('@/lib/refund-document');
    expect(()=>adjustmentRate(undefined,1500,[500,1500])).toThrow();
    expect(adjustmentRate([{...std,vatRateBps:500}],1500,[500])).toBe(500);
  });
}
