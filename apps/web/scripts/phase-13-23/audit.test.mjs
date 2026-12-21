import { isDeepStrictEqual } from 'node:util';
import { it, expect, vi } from 'vitest';
import { mode, pool, query, report, job, seed, back, credit, req, day } from '../phase-13-20/audit.test.mjs';

if (mode.endsWith('replaycheck')) {
  for (const op of ['processPayment','creditNote']) it('retains a completed '+op+' across expiry',async()=>{
    await seed(op);
    const pay=(await import('@/app/api/payments/record/route')).POST;
    const send=(amount=1000)=>op==='creditNote'?credit(op,amount,'one'):
      req(pay,{invoiceId:op,bookingId:op,amountHalalas:amount,paymentMethod:'bank_transfer',idempotencyKey:'one'});
    const expire=async()=>expect(await query(`update idempotency_keys set expires_at=now()-interval '1 day'
      where agency_id='aa' and id=$1 and status='complete' returning status`,['aa_'+op+'_one'])).toHaveLength(1);
    const first=await send();
    expect(first.status).toBe(200);
    await expire();
    const retries=await Promise.all([send(),send(),send()]);
    await expire();
    const changed=await send(1500);
    const [totals]=await query(`select paid_halalas::int paid,credited_halalas::int credited,
      (select count(*)::int from payments where invoice_id=$1) payments,
      (select count(*)::int from invoices where original_invoice_id=$1) notes
      from invoices where id=$1`,[op]);
    const result=report[op]={...totals,changed:changed.status,identical:retries.every(r=>isDeepStrictEqual(r,first))};
    expect(result).toEqual({changed:409,identical:true,...(op==='creditNote'?{credited:1000,paid:0,payments:0,notes:1}:
      {paid:1000,credited:0,payments:1,notes:0})});
    for(const r of retries) expect(r).toEqual(first);
  });
}

if(/cancel(race|window)$/.test(mode)) {
  for(const target of ['primary','backup']) it('rechecks an intervening cancellation before saving '+target,async()=>{
    const {PATCH}=await import('@/app/api/invoices/[id]/route');
    await seed(target,{missing:true});
    vi.spyOn(console,'error').mockImplementation(()=>{});
    const connect=pool.connect.bind(pool),patched=new WeakSet();
    let armed=true,cancelled=0,checks=0;
    vi.spyOn(pool,'connect').mockImplementation(async (...args)=>{
      if(typeof args[0]==='function')return connect(...args);
      const c=await connect();
      if(!patched.has(c)){
        patched.add(c);
        const next=c.query.bind(c);
        c.query=async(q,...rest)=>{
          const sql=q.text??q;
          if(armed && /select "id" from "invoices".*for update/i.test(sql) && (q.values??rest[0]??[]).includes(target)){
            checks++;
            if(target==='primary'||checks===2){
              armed=false;
              const r=await PATCH(new Request('http://localhost/',{method:'PATCH',body:JSON.stringify({action:'cancel'})}),{params:{id:target}});
              cancelled=r.status;
            }
          }
          if(armed && target==='backup' && /insert into "idempotency_keys"/i.test(sql))throw Error('synthetic failure');
          return next(q,...rest);
        };
      }
      return c;
    });
    const outcome=await job();
    armed=false;
    const [state]=await query(`select status,recognition_retry_at is not null marker,
      exists(select from idempotency_keys where id='job:recognize-revenue:'||$1) as saved,
      exists(select from agency_counters where counter_type='job:revenue-retry-ms:'||$1) as backup
      from invoices where id=$1`,[target]);
    report[target]={cancelled,checks,state,outcome};
    expect(cancelled).toBe(200);
    expect(outcome).toMatchObject({errors:1,recognized:0});
    expect(state).toEqual({status:'cancelled',saved:false,backup:false,marker:false});
  });
}

if(mode.endsWith('issuance')) {
  for(const op of ['directInvoice','supplierPayment','createInvoice']) it('protects '+op+' from changes and expiry',async()=>{
    const direct=op==='directInvoice',supplier=op==='supplierPayment';
    const handler=direct?(await import('@/app/api/invoices/create-direct/route')).POST:
      supplier?(await import('@/app/api/supplier-payments/create/route')).POST:(await import('@/app/api/invoices/create/route')).POST;
    if(!direct&&!supplier){
      const {db}=await import('@/lib/db');
      const {bookings,bookingLines}=await import('@/lib/schema');
      await db.insert(bookings).values({id:'trip',agencyId:'aa',bookingNumber:'Trip',serviceType:'package',totalPriceHalalas:1000});
      await db.insert(bookingLines).values({id:'tripline',agencyId:'aa',bookingId:'trip',serviceType:'package',
        description:'Package',revenueModel:'principal',vatCategory:'Z',vatRateBps:0,vatHalalas:0,
        unitPriceExclVatHalalas:1000,totalPriceExclVatHalalas:1000});
    }
    const body=direct?{buyerNameAr:'Buyer',lines:[{quantity:1,unitPriceHalalas:1000,descriptionAr:'Test'}]}:
      supplier?{payeeName:'Vendor',expenseCategory:'supplier',paymentMethod:'bank_transfer',amountHalalas:1000}:{bookingId:'trip'};
    const send=(fields={})=>req(handler,{...body,idempotencyKey:'same',...fields});
    const first=await send();
    expect(first.status,JSON.stringify(first.body)).toBe(200);
    const changed=await send(supplier?{amountHalalas:2000}:direct?{buyerNameAr:'Other'}:{bookingId:'other'});
    expect(await query("update idempotency_keys set expires_at=now()-interval '1 day' where agency_id='aa' and id=$1 returning status",['aa_'+op+'_same'])).toHaveLength(1);
    const retry=await send();
    const [counts]=await query(supplier?"select count(*)::int n from supplier_payments where agency_id='aa'":
      "select count(*)::int n from invoices where agency_id='aa' and booking_id is "+(direct?'null':'not null'));
    report[op]={changed:changed.status,retry:retry.status,identical:isDeepStrictEqual(first,retry),rows:counts.n};
    expect(report[op]).toEqual({changed:409,retry:200,identical:true,rows:1});
  });
}

if(mode.endsWith('inventory')) it('counts retained priorities and unverified refund evidence without crossing agencies or writing',async()=>{
  const {readFileSync}=await import('node:fs');
  const sql=readFileSync('scripts/phase-13-23/retention.sql','utf8');
  await seed('origin',{paid:8000});
  const unusual='a_"\\_%_مراجعة';
  for(const key of [unusual,'missing','mismatch']) expect((await back('origin',1000,key)).status).toBe(200);
  await query("delete from idempotency_keys where id='aa_processRefund_missing'");
  await query(`update idempotency_keys set result=result || '{"hash":"invalid"}'::jsonb where id='aa_processRefund_mismatch'`);
  await query(`insert into journal_entries(id,agency_id,entry_number,date,source,source_id,total_debit_halalas,total_credit_halalas)
    values ('old-entry','aa','old-entry',$1,'receipt','old-doc',500,500)`,[day]);
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,subtotal_halalas,total_halalas,journal_entry_id,original_invoice_id,recognition_retry_at)
    values ('old-doc','aa','old','381','issued',$1,500,500,'old-entry','origin',null),
      ('off','aa','off','388','cancelled',$1,1000,1000,null,null,now()),
      ('off2','bb','off2','388','cancelled',$1,1000,1000,null,null,null)`,[day]);
  await query(`insert into idempotency_keys(id,agency_id,status,result,expires_at) values
    ('aa_processRefund_old','aa','complete','{"creditNoteId":"old-doc"}',now()-interval '1 day'),
    ('aa_processRefund_pending','aa','pending',null,now()),
    ('aaXprocessRefundYwrong','aa','complete',null,now()),
    ('bb_processRefund_old','bb','complete','{"creditNoteId":"old-doc"}',now()-interval '1 day'),
    ('job:recognize-revenue:off','aa','failed',null,now()),
    ('job:recognize-revenue:off2','aa','failed',null,now())`);
  await query(`insert into agency_counters values ('aa','job:revenue-retry-ms:off',99),('aa','receipt-1999',3)`);
  const c=await pool.connect();
  try{
    await c.query('begin isolation level repeatable read read only');
    expect((await c.query('show transaction_read_only')).rows[0].transaction_read_only).toBe('on');
    const collect=async agency=>(await c.query(sql,[agency])).rows;
    const [aa]=await collect('aa'),[bb]=await collect('bb');
    report.inventory={aa,bb};
    expect(aa).toEqual({matching_refund_keys:1,review_refund_keys:2,expired_review_keys:1,incomplete_keys:1,
      review_notes:1,fingerprinted_without_key:1,cancelled_invoices:1,retry_rows:1,retry_counters:1,retry_timestamps:1});
    expect(bb).toEqual({matching_refund_keys:0,review_refund_keys:1,expired_review_keys:1,incomplete_keys:0,
      review_notes:0,fingerprinted_without_key:0,cancelled_invoices:0,retry_rows:0,retry_counters:0,retry_timestamps:0});
    expect(await collect('unknown')).toEqual([]);
    expect(await collect('')).toEqual([]);
  }finally{await c.query('rollback');c.release()}
});

if(mode.endsWith('fxproof')) it('recovers after a missing rate and replays the original settlement when rates change',async()=>{
  const handler=(await import('@/app/api/supplier-payments/create/route')).POST;
  const send=(minor=1000)=>req(handler,{idempotencyKey:'fx-test',payeeName:'Vendor',expenseCategory:'supplier',
    paymentMethod:'bank_transfer',foreignCurrency:'USD',foreignAmountMinor:minor,amountHalalas:0});
  const missing=await send();
  expect(missing.status).toBe(422);
  expect(await query("select id from idempotency_keys where agency_id='aa'")).toEqual([]);
  await query("insert into exchange_rates(id,agency_id,from_currency,to_currency,rate,effective_date) values ('fx','aa','USD','SAR',37500,$1)",[day]);
  const first=await send();
  expect(first.status,JSON.stringify(first.body)).toBe(200);
  expect(first.body).toMatchObject({amountHalalas:3750,appliedFxRate:3.75,appliedFxRateDate:day});
  await query("update exchange_rates set rate=39500 where id='fx'");
  await query("update idempotency_keys set expires_at=now()-interval '1 day' where id='aa_supplierPayment_fx-test'");
  const retry=await send();
  expect(retry).toEqual(first);
  const changed=await send(1200);
  expect(changed.status).toBe(409);
  const [proof]=await query(`select count(*)::int vouchers,sum(amount_halalas)::int settled from supplier_payments where agency_id='aa'`);
  report.fx={missing:missing.status,retry:retry.status,changed:changed.status,...proof};
  expect(proof).toEqual({vouchers:1,settled:3750});
});
