import { it, expect, vi } from 'vitest';
import { mode, pool, query, report, job, batch, tally, asOf, seed, back, post, credit, req, refund } from '../phase-13-20/audit.test.mjs';

if (mode.endsWith('expiry')) it('replays a completed refund even when its stored timestamp has elapsed',async()=>{
  await seed('expiry',{paid:8000});
  const send=(amount=1000)=>back('expiry',amount,'lost');
  const first=await send();
  expect(first.status).toBe(200);
  const expire=()=>query("update idempotency_keys set expires_at=now()-interval '1 day' where id='aa_processRefund_lost'");
  await expire();
  const results=await Promise.all([send(),send(),send()]);
  await expire();
  const altered=await send(1500);
  report.expiry={statuses:results.map(r=>r.status),changed:altered.status,
    distinct:new Set([first,...results].map(r=>r.body.creditNoteId)).size,
    payments:await query("select amount_halalas::int amount from payments where invoice_id='expiry' order by amount"),
    notes:(await query("select count(*)::int n from invoices where original_invoice_id='expiry'"))[0].n};
  expect(report.expiry).toEqual({statuses:[200,200,200],changed:409,distinct:1,payments:[{amount:-1000}],notes:1});
  results.forEach(r=>expect(r).toEqual(first));
});

function failWrites(both=false) {
  const connect=pool.connect.bind(pool);
  const patched=new WeakSet();
  let active=true;
  vi.spyOn(pool,'connect').mockImplementation(async (...args)=>{
    if(typeof args[0]==='function') return connect(...args);
    const c=await connect();
    if(!patched.has(c)){
      patched.add(c);
      const next=c.query.bind(c);
      c.query=(q,...rest)=>{
        const sql=q.text??q;
        if(active && (/insert into "idempotency_keys"/i.test(sql) ||
          (both && /insert into "agency_counters"/i.test(sql)))) throw Error('synthetic priority write fault');
        return next(q,...rest);
      };
    }
    return c;
  });
  return ()=>{active=false};
}

if (mode.endsWith('outage')) it('drains healthy invoices during a sustained write failure, including concurrent workers',async()=>{
  await batch(1000,400);
  const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
  const recover=failWrites();
  const runs=report.runs=[];
  for(let i=0;i<6;i++){
    const results=await Promise.all(Array.from({length:i===2?2:1},()=>job(asOf)));
    for (const {invoiceIds,...r} of results) {
      runs.push(r);
      expect(r.recognized+r.errors+r.skipped).toBeLessThanOrEqual(200);
    }
  }
  report.summary=await tally();
  report.lost=errors.mock.calls.filter(([s])=>s.includes('recognition_retry_not_saved')).length;
  expect(report.summary.map(r=>[r.postings,r.revenue,r.discrepancies])).toEqual([[300,3000000,0],[300,3000000,0]]);
  expect(report.lost).toBeGreaterThanOrEqual(400);
  expect(runs.reduce((n,r)=>n+r.recognized,0)).toBe(600);
  expect(runs.reduce((n,r)=>n+(r.retryFallbackSaved??0),0)).toBe(report.lost);
  recover();
  report.recovered=await job(asOf);
  expect(report.recovered.errors).toBe(200);
  expect(report.recovered.retrySaveErrors).toBeUndefined();
  expect(await tally()).toEqual(report.summary);
});

if(mode.endsWith('tabs')) it('rejects a second tab on the prior cancellation balance and permits a fresh intent',async()=>{
  await seed('tabs',{paid:8000});
  const send=(idempotencyKey,expectedCancelledHalalas,amount=1000)=>req(refund,{
    bookingId:'tabs',originalInvoiceId:'tabs',refundAmountHalalas:amount,cancellationFeeHalalas:0,
    reason:'fixture',idempotencyKey,expectedCancelledHalalas,
  });
  const responses=await Promise.all([send('tab0',0),send('tab1',0)]);
  report.concurrent=responses.map(r=>r.status).sort();
  expect(report.concurrent).toEqual([200,409]);
  const index=responses.findIndex(r=>r.status===200);
  expect(await send('tab'+index,0)).toEqual(responses[index]);
  expect((await send('tab'+index,1000,2000)).status).toBe(409);
  expect((await send('bad',-1)).status).toBe(400);
  expect((await send('fresh',1000)).status).toBe(200);
  report.state=await query("select paid_halalas::int paid,cancelled_halalas::int cancelled,credited_halalas::int credited from invoices where id='tabs'");
  expect(report.state).toEqual([{paid:6000,cancelled:2000,credited:2000}]);
  expect(await query('select amount_halalas::int amount from payments')).toEqual([{amount:-1000},{amount:-1000}]);
});

if(mode.endsWith('isolation')){
  it('records a last-resort priority after both stores fail without recognizing the invoice',async()=>{
    await seed('broken',{missing:true});
    const logs=vi.spyOn(console,'error').mockImplementation(()=>{});
    const restore=failWrites(true);
    report.both=await job();
    restore();
    expect(report.both).toMatchObject({recognized:0,errors:1,retrySaveErrors:1,retryInvoiceSaved:1});
    expect(logs.mock.calls.some(([s])=>s.includes('recognition_retry_priority_lost'))).toBe(false);
    expect(await query("select revenue_recognized_at mark from invoices where id='broken'")).toEqual([{mark:null}]);
  });
  it('clears only its own fallback after a failed closed-period claim is repaired',async()=>{
    const [year,month]=new Date().toISOString().slice(0,7).split('-').map(Number);
    await seed('good');
    await query("insert into accounting_periods(id,agency_id,period_year,period_month,is_locked) values ('closed','aa',$1,$2,true)",[year,month]);
    await query("insert into agency_counters values ('bb','job:revenue-retry-ms:good',15), ('aa','receipt-2020',17)");
    vi.spyOn(console,'error').mockImplementation(()=>{});
    const recover=failWrites();
    report.blocked=await job();
    recover();
    expect(report.blocked.retryFallbackSaved).toBe(2);
    await query("update accounting_periods set is_locked=false where id='closed'");
    const before=await query("select agency_id,counter_type from agency_counters where counter_type like 'job:%'");
    expect(before).toHaveLength(3);
    expect((await post('good')).body.recognized).toBe(1);
    report.remaining=await query("select agency_id,counter_type,current_value from agency_counters where counter_type in ('job:revenue-retry-ms:good','receipt-2020') order by agency_id");
    expect(report.remaining).toEqual([
      {agency_id:'aa',counter_type:'receipt-2020',current_value:'17'},
      {agency_id:'bb',counter_type:'job:revenue-retry-ms:good',current_value:'15'}]);
  });
}

if(mode.endsWith('cutoff')) it('stops starting claims once the clock reaches the deadline and resumes',async()=>{
  await batch(8,0);
  const start=Date.now(), clock=vi.spyOn(Date,'now').mockReturnValue(start);
  const periods=await import('@/lib/period-lock');
  const check=periods.assertPeriodOpen;
  const guard=vi.spyOn(periods,'assertPeriodOpen').mockImplementationOnce(async(...args)=>{
    clock.mockReturnValue(start+5000);
    return check(...args);
  });
  report.cutoff=await job(asOf,start+5000);
  expect(guard).toHaveBeenCalledTimes(1);
  clock.mockRestore();
  expect(report.cutoff).toMatchObject({recognized:1,errors:0,deferredByBudget:7,oldestDueDate:'2020-01-01'});
  expect((await job(asOf)).recognized).toBe(7);
  report.summary=await tally();
  expect(report.summary.every(r=>!r.discrepancies)).toBe(true);
});

if(mode.endsWith('vendors') || mode.endsWith('anchor')) it('checks three suppliers against AP after each partial credit, including a remainder tie',async()=>{
  const {db}=await import('@/lib/db');
  const {suppliers,bookings,bookingLines}=await import('@/lib/schema');
  const issue=(await import('@/app/api/invoices/create/route')).POST;
  const agencyId='aa',bookingId='multi';
  await db.insert(bookings).values({id:bookingId,agencyId,bookingNumber:'Multi',serviceType:'package',
    totalPriceHalalas:14000,costPriceHalalas:7000});
  for (const [supplierId,cost] of [['a',1000],['b',3000],['c',3000]]){
    await db.insert(suppliers).values({id:supplierId,agencyId,nameAr:supplierId});
    await db.insert(bookingLines).values({id:'line-'+supplierId,agencyId,bookingId,supplierId,serviceType:'package',
      description:'Package '+supplierId,revenueModel:'principal',vatCategory:'Z',vatRateBps:0,vatHalalas:0,
      unitPriceExclVatHalalas:cost*2,totalPriceExclVatHalalas:cost*2,unitCostHalalas:cost,totalCostHalalas:cost});
  }
  const sale=await req(issue,{bookingId,idempotencyKey:crypto.randomUUID()});
  expect(sale.status,JSON.stringify(sale.body)).toBe(200);
  const transition=mode.endsWith('anchor');
  const aging=(await import('@/app/api/reports/supplier-aging/route')).GET;
  if(transition){
    const pay=(await import('@/app/api/payments/record/route')).POST;
    const payment=await req(pay,{bookingId,invoiceId:sale.body.invoiceId,paymentMethod:'bank_transfer',
      amountHalalas:7000,idempotencyKey:crypto.randomUUID()});
    expect(payment.status,JSON.stringify(payment.body)).toBe(200);
  }
  report.steps=[];
  const snapshot=async()=>{
    const balances=(await query("select balance_halalas::int balance from suppliers where agency_id='aa' order by id")).map(row=>row.balance);
    const [{ap}]=await query("select sum(credit_halalas-debit_halalas)::int ap from journal_lines where agency_id='aa' and account_code='2000'");
    const [row]=await query('select supplier_reversal_base_halalas::int base from invoices where id=$1',[sale.body.invoiceId]);
    const response=await aging(new Request('http://localhost/api/reports/supplier-aging'));
    const view=await response.json();
    expect(response.status,JSON.stringify(view)).toBe(200);
    expect(view.reconciliation.difference).toBe(0);
    expect(view.totals.unallocated).toBe(0);
    expect(view.totals.total).toBe(ap);
    report.steps.push({balances,ap,base:row.base,unallocated:view.totals.unallocated});
    expect(balances.reduce((a,b)=>a+b,0)).toBe(ap);
    expect(balances.every(n=>n>=0)).toBe(true);
  };
  await snapshot();
  for(const [index,amount] of [6,2,13992].entries()){
    if(transition) vi.stubEnv('MASARAT_MONOTONE_SUPPLIER_CREDITS',index===1?'true':'false');
    const result=transition && index===1
      ? await req(refund,{bookingId,originalInvoiceId:sale.body.invoiceId,refundAmountHalalas:amount,
          cancellationFeeHalalas:0,reason:'fixture',idempotencyKey:crypto.randomUUID()})
      : await credit(sale.body.invoiceId,amount);
    expect(result.status,JSON.stringify(result.body)).toBe(200);
    await snapshot();
  }
  expect(report.steps.map(r=>r.ap)).toEqual([7000,6997,6996,0]);
  expect(report.steps.at(-1).balances).toEqual([0,0,0]);
  expect(report.steps.map(s=>s.base)).toEqual(transition?[null,null,3,3]:[null,null,null,null]);
  expect(report.steps[1].balances).toEqual([999,2999,2999]);
  expect(report.steps[2].balances).toEqual(transition?[999,2998,2999]:[1000,2998,2998]);
  report.increases=report.steps.flatMap(({balances},step)=>balances.flatMap((value,i)=>
    step && value>report.steps[step-1].balances[i]?[{step,supplier:i,increase:value-report.steps[step-1].balances[i]}]:[]));
});
