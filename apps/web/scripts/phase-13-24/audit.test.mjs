import {expect,it,vi} from 'vitest';
import {mode,query,report,seed,refund} from '../phase-13-20/audit.test.mjs';

async function send(fn,body,delivery='v1'){
  const headers={'Content-Type':'application/json'};
  if(delivery)headers['X-Masarat-Delivery']=delivery;
  const r=await fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(body)}));
  return {status:r.status,body:await r.json()};
}
const ack=(fn,receipt)=>send(fn,{receipt},'ack');
const payload=(id,key,amount=1000)=>({invoiceId:id,bookingId:id,amountHalalas:amount,
  paymentMethod:'bank_transfer',idempotencyKey:key});

if(mode.endsWith('devices'))it('recovers one collection after a lost response on a different device',async()=>{
  const pay=(await import('@/app/api/payments/record/route')).POST;
  await seed('cross');
  const a=await send(pay,payload('cross','device-A'));
  expect(a.status).toBe(200);
  const [b,c]=await Promise.all(['device-B','device-C'].map(k=>send(pay,payload('cross',k))));
  const [totals]=await query(`select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id='cross'`);
  report.cross={...totals,distinct:new Set([a,b,c].map(r=>r.body.paymentId)).size};
  expect(report.cross).toEqual({n:1,paid:1000,distinct:1});
  for(const r of [b,c]){
    expect(r.status).toBe(200);
    expect(r.body.recovered).toBe(true);
    expect(r.body.receipt).toBe(a.body.receipt);
  }
  expect((await ack(pay,b.body.receipt)).status).toBe(200);
  const next=await send(pay,payload('cross','separate'));
  expect(next.body.paymentId).not.toBe(a.body.paymentId);
  expect((await ack(pay,a.body.receipt)).status).toBe(200);
  const replay=await send(pay,payload('cross','new-browser'));
  expect(replay.body.paymentId).toBe(next.body.paymentId);
  expect((await send(pay,payload('cross','device-B'))).body.paymentId).toBe(a.body.paymentId);
  expect((await send(pay,payload('cross','device-B',1200))).status).toBe(409);
  report.after=await query("select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id='cross'");
  expect(report.after).toEqual([{n:2,paid:2000}]);
});

if(mode.endsWith('delivery')){
  it('separates actors, agencies and operations and ignores stale or foreign acknowledgements',async()=>{
    const auth=await import('@/lib/api-auth');
    const session=vi.spyOn(auth,'verifyAuth');
    const as=(uid,agencyId='aa',role='owner')=>session.mockResolvedValue({uid,agencyId,role});
    const pay=(await import('@/app/api/payments/record/route')).POST;
    const direct=(await import('@/app/api/invoices/create-direct/route')).POST;
    const body={buyerNameAr:'Buyer',lines:[{quantity:1,unitPriceHalalas:1000,descriptionAr:'Service'}]};
    const issue=key=>send(direct,{...body,idempotencyKey:key});
    as('a');
    const a=await issue('a');
    expect(a.status).toBe(200);
    expect(a.body.receipt).toMatch(/^[0-9a-f]{64}\.[0-9a-f]{64}$/);
    expect((await ack(pay,a.body.receipt)).status).toBe(200);
    expect((await ack(direct,'invalid')).status).toBe(400);
    expect((await send(direct,{receipt:a.body.receipt,...body},'ack')).status).toBe(400);
    as('b');
    expect((await ack(direct,a.body.receipt)).status).toBe(200);
    const b=await issue('b');
    expect(b.body.id).not.toBe(a.body.id);
    as('a','bb');
    expect((await ack(direct,a.body.receipt)).status).toBe(200);
    const other=await issue('a');
    expect(other.body.id).not.toBe(a.body.id);
    as('a','aa','viewer');
    expect((await ack(direct,a.body.receipt)).status).toBe(403);
    as('a');
    const recovered=await issue('fresh');
    expect(recovered.body).toMatchObject({recovered:true,id:a.body.id});
    report.isolation=await query('select agency_id agency,count(*)::int n from invoices group by agency_id order by agency_id');
    expect(report.isolation).toEqual([{agency:'aa',n:2},{agency:'bb',n:1}]);
  });

  it('returns the committed refund on a refreshed opening balance without reissuing cash',async()=>{
    await seed('ref',{paid:8000});
    const sendRefund=(key,expected)=>send(refund,{bookingId:'ref',originalInvoiceId:'ref',refundAmountHalalas:1000,
      cancellationFeeHalalas:0,reason:'travel',expectedCancelledHalalas:expected,idempotencyKey:key});
    const first=await sendRefund('a',0);
    expect(first.status).toBe(200);
    const replay=await sendRefund('b',1000);
    expect(replay.body).toMatchObject({creditNoteId:first.body.creditNoteId,recovered:true});
    expect((await sendRefund('a',1000)).status).toBe(409);
    const [prior]=await query("select count(*)::int n,sum(amount_halalas)::int cash from payments where invoice_id='ref'");
    expect(prior).toEqual({n:1,cash:-1000});
    await ack(refund,replay.body.receipt);
    expect((await sendRefund('stale',0)).status).toBe(409);
    expect((await sendRefund('next',1000)).status).toBe(200);
    report.refunds=await query("select count(*)::int n,sum(amount_halalas)::int cash from payments where invoice_id='ref'");
    expect(report.refunds).toEqual([{n:2,cash:-2000}]);
  });

  it('replays the original supplier voucher across a rate change and rolls the slot back on failure',async()=>{
    const supplier=(await import('@/app/api/supplier-payments/create/route')).POST;
    const submit=key=>send(supplier,{payeeName:'Vendor',expenseCategory:'supplier',paymentMethod:'bank_transfer',
      amountHalalas:0,foreignCurrency:'USD',foreignAmountMinor:1000,idempotencyKey:key});
    const slots=()=>query("select count(*)::int n from idempotency_keys where id like 'delivery:v1:%'");
    const before=await slots();
    expect((await submit('one')).status).toBe(422);
    expect(await slots()).toEqual(before);
    await query("insert into exchange_rates(id,agency_id,from_currency,to_currency,rate,effective_date) values ('fx','aa','USD','SAR',37500,current_date::text)");
    const first=await submit('one');
    expect(first.status).toBe(200);
    await query("update exchange_rates set rate=39500 where id='fx'");
    const replay=await submit('two');
    expect(replay.body).toMatchObject({amountHalalas:3750,id:first.body.id,recovered:true});
    await ack(supplier,replay.body.receipt);
    expect((await submit('three')).body).toMatchObject({amountHalalas:3950,recovered:false});
    report.vouchers=await query("select count(*)::int n,sum(amount_halalas)::int total from supplier_payments");
    expect(report.vouchers).toEqual([{n:2,total:7700}]);
  });

  it('restores the same booking invoice and never submits the recovered document twice',async()=>{
    const create=(await import('@/app/api/invoices/create/route')).POST;
    const {db}=await import('@/lib/db');
    const {bookings,bookingLines}=await import('@/lib/schema');
    const {submitInvoiceToZatca}=await import('@/lib/zatca-einvoice');
    submitInvoiceToZatca.mockClear();
    await db.insert(bookings).values({id:'trip',agencyId:'aa',bookingNumber:'Trip',serviceType:'package',totalPriceHalalas:1000});
    await db.insert(bookingLines).values({id:'tripline',agencyId:'aa',bookingId:'trip',serviceType:'package',
      description:'Package',revenueModel:'principal',vatCategory:'Z',vatRateBps:0,vatHalalas:0,
      unitPriceExclVatHalalas:1000,totalPriceExclVatHalalas:1000});
    const issue=key=>send(create,{bookingId:'trip',idempotencyKey:key});
    const [first,second]=await Promise.all([issue('trip1'),issue('trip2')]);
    expect(first.status).toBe(200);
    expect(second.body.invoiceId).toBe(first.body.invoiceId);
    expect([first.body.recovered,second.body.recovered].sort()).toEqual([false,true]);
    expect(submitInvoiceToZatca).toHaveBeenCalledTimes(1);
    report.booking=await query("select count(*)::int n from invoices where booking_id='trip'");
    expect(report.booking).toEqual([{n:1}]);
  });
}

if(mode.endsWith('receipts')){
  it('keeps the original contract for clients without the delivery protocol',async()=>{
    const pay=(await import('@/app/api/payments/record/route')).POST;
    await seed('legacy');
    const first=await send(pay,payload('legacy','a'),null);
    expect(first.status).toBe(200);
    expect(first.body.receipt).toBeUndefined();
    expect(await send(pay,payload('legacy','a'),null)).toEqual(first);
    expect((await send(pay,payload('legacy','a',2000),null)).status).toBe(409);
    expect(await query("select id from idempotency_keys where id like 'delivery:v1:%'")).toHaveLength(0);
  });
  it('clears only the delivery result and retains both financial keys, including after retries',async()=>{
    const pay=(await import('@/app/api/payments/record/route')).POST;
    await seed('proof');
    const first=await send(pay,payload('proof','one'));
    const second=await send(pay,payload('proof','two'));
    expect(first.body.paymentId).toBe(second.body.paymentId);
    for(let i=0;i<2;i++)expect((await ack(pay,first.body.receipt)).status).toBe(200);
    report.proof=await query(`select count(*) filter(where id like 'delivery:v1:%' and result is null)::int acknowledged,
      count(*) filter(where id in ('aa_processPayment_one','aa_processPayment_two') and status='complete' and result->>'hash' is not null)::int keys
      from idempotency_keys`);
    expect(report.proof).toEqual([{acknowledged:1,keys:2}]);
    expect((await send(pay,payload('proof','one'))).body.paymentId).toBe(first.body.paymentId);
  });
}

if(mode.endsWith('boundaries')){
  it('preserves the receipt but reads current outstanding after later collections and credits',async()=>{
    const pay=(await import('@/app/api/payments/record/route')).POST;
    const credit=(await import('@/app/api/invoices/credit-note/route')).POST;
    await seed('balance');
    const first=await send(pay,payload('balance','original'));
    expect(first.body.remainingDueHalalas).toBe(9000);
    const more=await send(pay,payload('balance','more',2000));
    expect(more.status).toBe(200);
    const note=await send(credit,{originalInvoiceId:'balance',reason:'fixture',subtotalHalalas:7000,
      vatHalalas:0,idempotencyKey:'adjustment'},null);
    expect(note.status).toBe(200);
    const recovered=await send(pay,payload('balance','other-device'));
    const [row]=await query("select paid_halalas::int paid, credited_halalas::int credited, (total_halalas-paid_halalas-credited_halalas)::int due from invoices where id='balance'");
    report.current={...row,returned:recovered.body.remainingDueHalalas,status:recovered.body.invoiceStatus};
    expect(row).toEqual({paid:3000,credited:7000,due:0});
    expect(recovered.body).toMatchObject({paymentId:first.body.paymentId,receiptNumber:first.body.receiptNumber,
      remainingDueHalalas:0,invoiceStatus:'settled',recovered:true,
      currentInvoice:{paidHalalas:3000,creditedHalalas:7000,cancelledHalalas:7000}});
  });
  it('labels same-key replay as recovered and keeps the original receipt after expiration',async()=>{
    const pay=(await import('@/app/api/payments/record/route')).POST;
    await seed('old');
    const original=await send(pay,payload('old','saved'));
    await query("update idempotency_keys set expires_at=now()-interval '1 day' where id='aa_processPayment_saved'");
    const late=await send(pay,payload('old','saved'));
    report.expired={status:late.status,recovered:late.body.recovered,same:late.body.paymentId===original.body.paymentId};
    expect(report.expired).toEqual({status:200,recovered:true,same:true});
    expect(late.body.receipt).toBe(original.body.receipt);
  });
  it('does not bind a second operator to a different operator’s delivery under the same key',async()=>{
    const pay=(await import('@/app/api/payments/record/route')).POST;
    const auth=await import('@/lib/api-auth');
    const session=vi.spyOn(auth,'verifyAuth');
    await seed('operator');
    session.mockResolvedValue({uid:'operator1',agencyId:'aa',role:'owner'});
    const first=await send(pay,payload('operator','operator'));
    session.mockResolvedValue({uid:'operator2',agencyId:'aa',role:'owner'});
    const clash=await send(pay,payload('operator','operator'));
    report.operator={status:clash.status,shared:!!first.body.receipt && clash.body.receipt===first.body.receipt};
    expect(first.status).toBe(200);
    expect(report.operator).toEqual({status:409,shared:false});
    expect(await query("select count(*)::int n from payments where invoice_id='operator'")).toEqual([{n:1}]);
  });
  it('distinguishes a late existing alias from an unseen key after acknowledgement',async()=>{
    const pay=(await import('@/app/api/payments/record/route')).POST;
    await seed('late-key');
    const a=await send(pay,payload('late-key','late-a'));
    const b=await send(pay,payload('late-key','late-b'));
    expect(b.body.paymentId).toBe(a.body.paymentId);
    await ack(pay,b.body.receipt);
    const c=await send(pay,payload('late-key','late-c'));
    expect(c.body.paymentId).not.toBe(a.body.paymentId);
    const delayed=await send(pay,payload('late-key','late-b'));
    expect(delayed.body.paymentId).toBe(a.body.paymentId);
    await ack(pay,delayed.body.receipt);
    const d=await send(pay,payload('late-key','late-d'));
    expect(d.body.paymentId).toBe(c.body.paymentId);
    [report.late]=await query("select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id='late-key'");
    expect(report.late).toEqual({n:2,paid:2000});
  });
}
