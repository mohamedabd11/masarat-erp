import { beforeAll, it, expect } from 'vitest';
import { day, req, query, report } from '../phase-13-20/audit.test.mjs';

let add, cancel, issue, debit, direct;
beforeAll(async () => {
  add = (await import('@/app/api/bookings/[id]/lines/route')).POST;
  cancel = (await import('@/app/api/bookings/[id]/lines/[lineId]/route')).PATCH;
  issue = (await import('@/app/api/invoices/create/route')).POST;
  debit = (await import('@/app/api/invoices/debit-note/route')).POST;
  direct = (await import('@/app/api/invoices/create-direct/route')).POST;
  await query("update agencies set is_vat_registered=true,vat_rate=15,vat_number='300000000000003' where id='aa'");
  report.cases = {};
});

async function seed(id, legacy, modern, amount=11500) {
  await query(`insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,status)
    values ($1,'aa',$1,'hotel',$2,'confirmed')`, [id,amount]);
  if (legacy) await query(`insert into booking_lines(id,booking_id,agency_id,service_type,description,
      unit_price_excl_vat_halalas,total_price_excl_vat_halalas,vat_rate_bps,is_legacy)
    values ('old-'||$1,$1,'aa','hotel','aggregate',11500,11500,0,true)`,[id]);
  if (modern) await query(`insert into booking_lines(id,booking_id,agency_id,service_type,description,
      unit_price_excl_vat_halalas,total_price_excl_vat_halalas,vat_halalas,revenue_model)
    values ('new-'||$1,$1,'aa','hotel','extra',2000,2000,300,'principal')`,[id]);
}
async function state(id) {
  return (await query(`select (select total_price_halalas::int from bookings where id=$1) amount,
    (select count(*)::int from booking_lines where booking_id=$1 and status='active') active,
    (select count(*)::int from invoices) docs,(select count(*)::int from journal_entries) entries,
    (select count(*)::int from idempotency_keys) keys`,[id]))[0];
}
const extra = id => req(r=>add(r,{params:{id}}),{description:'extra',quantity:1,serviceType:'hotel',
  unitPriceExclVatHalalas:2000,unitCostHalalas:0,revenueModel:'principal',vatCategory:'S'});
const bill = bookingId => req(issue,{bookingId,idempotencyKey:bookingId});
async function reject(id, run) {
  const before = await state(id);
  const {status} = await run();
  const after = await state(id);
  report.cases[id]={status,before,after};
  expect(status).toBe(422);
  expect(after).toEqual(before);
}
for (const [id,legacy,modern,action] of [
  ['backfilled',true,false,extra],['unbackfilled',false,false,extra],
  ['mixed-add',true,true,extra],['mixed-issue',true,true,bill],
  ['mixed-drop',true,true,id=>req(r=>cancel(r,{params:{id,lineId:'new-'+id}}),{action:'cancel'})],
]) {
  it('protects the original aggregate on '+id,async()=>{
    await seed(id,legacy,modern);
    await reject(id,()=>action(id));
  });
}

it('still issues a pure historical booking and allows a first line on an empty booking',async()=>{
  await seed('pure',true,false);
  await seed('empty',false,false,0);
  expect((await extra('empty')).status).toBe(200);
  for(const [id,gross] of [['pure',11500],['empty',2300]]) {
    const {status}=await bill(id);
    const [doc]=await query('select total_halalas::int gross from invoices where booking_id=$1',[id]);
    report.cases[id]={status,...doc};
    expect(report.cases[id]).toEqual({status:200,gross});
  }
});

for (const [id,net,tax,gross,expected] of [
  ['missing-base',0,1500,11500,422],['off-by-one',10000,1500,11499,422],
  ['valid-history',10000,500,10500,200],['valid-no-tax',10000,0,10000,200],
]) {
  it('validates an aggregate debit original '+id,async()=>{
    await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,
      subtotal_halalas,vat_halalas,total_halalas) values($1,'aa',$1,'388','issued',$2,$3,$4,$5)`,[id,day,net,tax,gross]);
    const run=()=>req(debit,{originalInvoiceId:id,idempotencyKey:id,reason:'fee',
      lines:[{descriptionAr:'fee',quantity:1,unitPriceHalalas:1000}]});
    if(expected===422)return reject(id,run);
    const first=await run();
    const again=await run();
    const rows=await query('select vat_halalas::int vat,total_halalas::int gross from invoices where original_invoice_id=$1',[id]);
    report.cases[id]={status:first.status,replay:again.status,rows};
    expect([first.status,again.status]).toEqual([200,200]);
    expect(rows).toEqual([{vat:tax/10,gross:1000+tax/10}]);
  });
}

it('supports valid keyless and keyed direct invoices and preserves per-line rounding',async()=>{
  for(const key of [undefined,'modern']){
    const body={buyerNameAr:'Test',idempotencyKey:key,lines:[2,10].map((unitPriceHalalas,i)=>({
      descriptionAr:'Test',serviceType:'flight',quantity:i+1,unitPriceHalalas}))};
    const first=await req(direct,body);
    expect(first.status).toBe(200);
    if(key){
      const replay=await req(direct,body);
      expect(replay.body.id).toEqual(first.body.id);
      expect((await req(direct,{...body,lines:body.lines.slice(1)})).status).toBe(409);
    }
    const [row]=await query('select subtotal_halalas::int net,vat_halalas::int vat,total_halalas::int gross from invoices where id=$1',[first.body.id]);
    report.cases[key??'keyless']={status:first.status,...row};
    expect(row).toEqual({net:22,vat:3,gross:25});
  }
});

it('rolls back a second line if the aggregate is no longer a safe integer',async()=>{
  const id='too-large';
  await seed(id,false,false,0);
  const large=()=>req(r=>add(r,{params:{id}}),{description:'extra',quantity:1,serviceType:'hotel',
    unitPriceExclVatHalalas:4000000000000001,unitCostHalalas:0,revenueModel:'principal',vatCategory:'S'});
  expect((await large()).status).toBe(200);
  const second=await large();
  const [row]=await query(`select total_price_halalas::text amount,
    (select count(*)::int from booking_lines where booking_id=$1) lines from bookings where id=$1`,[id]);
  report.cases[id]={status:second.status,...row};
  expect(report.cases[id]).toEqual({status:422,amount:'4600000000000001',lines:1});
});

it('does not persist a negative or out-of-range configured direct VAT rate',async()=>{
  try {
    for(const rate of [-1,101]){
      await query("update agencies set vat_rate=$1 where id='aa'",[rate]);
      const run=()=>req(direct,{buyerNameAr:'Test',idempotencyKey:'invalid-rate-'+rate,
        lines:[{descriptionAr:'Test',quantity:1,unitPriceHalalas:10000}]});
      await reject('rate-'+rate,run);
    }
  } finally { await query("update agencies set vat_rate=15 where id='aa'"); }
});
