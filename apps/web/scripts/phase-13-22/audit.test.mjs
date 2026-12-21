import { it,expect,vi } from 'vitest';
import { mode, pool, query, report, job, batch, tally, asOf, seed, back, post, credit, req, refund, day } from '../phase-13-20/audit.test.mjs';

if(mode.endsWith('deleted')) it('recovers an identical partial refund after cache deletion, without paying again',async()=>{
  await seed('lost',{paid:8000});
  const send=(amount=1000)=>back('lost',amount,'receipt-1');
  const first=await send();
  expect(first.status).toBe(200);
  const remove=()=>query("delete from idempotency_keys where agency_id='aa' and id='aa_processRefund_receipt-1' returning id");
  expect(await remove()).toHaveLength(1);
  const retries=await Promise.all([send(),send(),send()]);
  expect(await remove()).toHaveLength(1);
  const changed=await send(1500);
  const [cash]=await query("select count(*)::int movements, sum(amount_halalas)::int cash from payments where invoice_id='lost'");
  report.afterDeletion={...cash,changed:changed.status,identical:retries.every(r=>r.body.creditNoteId===first.body.creditNoteId),
    notes:(await query("select count(*)::int n from invoices where original_invoice_id='lost'"))[0].n};
  expect(report.afterDeletion).toEqual({movements:1,cash:-1000,notes:1,changed:409,identical:true});
  for(const r of retries) expect(r).toEqual(first);
});

function disablePriorityStores(all=false, onlyPrimary=false) {
  const connect=pool.connect.bind(pool), patched=new WeakSet();
  let active=true;
  vi.spyOn(pool,'connect').mockImplementation(async (...args)=>{
    if(typeof args[0]==='function') return connect(...args);
    const c=await connect();
    if(!patched.has(c)){
      patched.add(c);
      const next=c.query.bind(c);
      c.query=(q,...rest)=>{
        const sql=q.text??q;
        const params=q.values??rest[0]??[];
        if(active && (/insert into "idempotency_keys"/i.test(sql) ||
          (!onlyPrimary && /insert into "agency_counters"/i.test(sql) && params.some(v=>String(v).startsWith('job:revenue-retry-ms:'))) ||
          (all && /update "invoices" set "recognition_retry_at"/i.test(sql)))) throw Error('synthetic storage fault');
        return next(q,...rest);
      };
    }
    return c;
  });
  return ()=>{active=false};
}
if(mode.endsWith('blackout')) it('advances while both priority stores reject writes, without blocking journal counters',async()=>{
  await batch(450,200);
  vi.spyOn(console,'error').mockImplementation(()=>{});
  const restore=disablePriorityStores();
  report.runs=[];
  for(let i=0;i<3;i++){
    const {invoiceIds,...counts}=await job(asOf);
    report.runs.push(counts);
  }
  restore();
  report.summary=await tally();
  expect(report.runs.map(r=>r.recognized)).toEqual([0,200,50]);
  expect(report.runs[0].retryInvoiceSaved).toBe(200);
  expect(report.summary.every(r=>r.discrepancies===0 && r.postings===125)).toBe(true);
});

if(mode.endsWith('strict')) it('guards new legacy requests after opt-in but preserves old successful retries',async()=>{
  await seed('strict',{paid:8000});
  const legacy=()=>back('strict',1000,'prior');
  const first=await legacy();
  expect(first.status).toBe(200);
  vi.stubEnv('MASARAT_REQUIRE_REFUND_SNAPSHOT','true');
  expect(await legacy()).toEqual(first);
  await query("delete from idempotency_keys where id='aa_processRefund_prior' and agency_id='aa'");
  expect(await legacy()).toEqual(first);
  const old=await back('strict',1000,'fresh');
  const current=await req(refund,{bookingId:'strict',originalInvoiceId:'strict',idempotencyKey:'fresh',
    expectedCancelledHalalas:1000,refundAmountHalalas:1000,cancellationFeeHalalas:0,reason:'fixture'});
  report.rollout=[old.status,current.status];
  expect(report.rollout).toEqual([409,200]);
  const [counts]=await query("select count(*)::int n, sum(amount_halalas)::int cash from payments where invoice_id='strict'");
  expect(counts).toEqual({n:2,cash:-2000});
});

if(mode.endsWith('exhausted')) it('alerts when all three saves fail, then clears the last-resort marker after reopening',async()=>{
  await seed('repair');
  const [year,month]=day.split('-').map(Number);
  await query("insert into accounting_periods(id,agency_id,period_year,period_month,is_locked) values ('lock','aa',$1,$2,true)",[year,month]);
  const logs=vi.spyOn(console,'error').mockImplementation(()=>{});
  const original=pool.connect;
  const all=disablePriorityStores(true);
  report.lost=await job();
  all();
  expect(report.lost).toMatchObject({errors:1,recognized:0,retryPriorityLost:1});
  expect(logs.mock.calls.some(([s])=>s.includes('recognition_retry_priority_lost'))).toBe(true);
  expect(await query("select recognition_retry_at from invoices where id='repair'")).toEqual([{recognition_retry_at:null}]);
  pool.connect=original;
  const restore=disablePriorityStores();
  report.saved=await job();
  restore();
  expect(report.saved.retryInvoiceSaved).toBe(1);
  expect(await query("select recognition_retry_at is not null saved,revenue_recognized_at claimed from invoices where id='repair'")).toEqual([{saved:true,claimed:null}]);
  await query("update accounting_periods set is_locked=false where id='lock'");
  const results=await Promise.all([job(),post('repair')]);
  expect(results[0].recognized+results[1].body.recognized).toBe(1);
  expect(await query("select recognition_retry_at from invoices where id='repair'")).toEqual([{recognition_retry_at:null}]);
  report.repaired=await tally();
  expect(report.repaired[0]).toMatchObject({postings:1,revenue:10000,discrepancies:0});
});

if(mode.endsWith('historical')){
  it('distinguishes a non-deferred legacy sale from a missing deferred journal and a future service',async()=>{
    await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,subtotal_halalas,total_halalas,deferred_until)
      values ('legacy','aa','legacy','388','issued',$1,10000,10000,null),
      ('future','aa','future','388','overdue',$1,10000,10000,'2099-12-31')`,[day]);
    await seed('missing-entry',{missing:true,paid:8000});
    const early=await post('future');
    const blocked=await credit('missing-entry',1000);
    const refundBlocked=await back('missing-entry',1000);
    const fallback=await credit('legacy',1000);
    report.history={early:early.body.recognized,blocked:blocked.status,refund:refundBlocked.status,legacy:fallback.status};
    expect(report.history).toEqual({early:0,blocked:409,refund:409,legacy:200});
    expect(await query("select original_invoice_id original,total_halalas::int total from invoices where type='381' and original_invoice_id in ('legacy','future','missing-entry')"))
      .toEqual([{original:'legacy',total:1000}]);
    expect(await query("select id from invoices where revenue_recognized_at is not null and type='388'")).toEqual([]);
    expect(await query("select id from payments where invoice_id in ('legacy','future','missing-entry')")).toEqual([]);
  });
  it('prevents reuse against a different sale after deleting the lookup row',async()=>{
    for(const id of ['one','two']) await seed(id,{paid:8000});
    const first=await back('one',1000,'shared');
    expect(first.status).toBe(200);
    expect(await query("delete from idempotency_keys where agency_id='aa' and id='aa_processRefund_shared' returning id")).toHaveLength(1);
    const other=await back('two',1000,'shared');
    report.otherSale=other.status;
    expect(other.status).toBe(409);
    expect(await back('one',1000,'shared')).toEqual(first);
    expect(await query("select invoice_id sale,amount_halalas::int amount from payments where invoice_id in ('one','two')")).toEqual([{sale:'one',amount:-1000}]);
  });
}

if(mode.endsWith('retention')) it('keeps cancelled sales out of the queue even when old retry metadata is retained',async()=>{
  const {PATCH}=await import('@/app/api/invoices/[id]/route');
  await seed('retained');
  const [year,month]=day.split('-').map(Number);
  await query("insert into accounting_periods(id,agency_id,period_year,period_month,is_locked) values ('lock','aa',$1,$2,true)",[year,month]);
  vi.spyOn(console,'error').mockImplementation(()=>{});
  expect((await job()).errors).toBe(1);
  const original=pool.connect;
  const primary=disablePriorityStores(false,true);
  expect((await job()).retryFallbackSaved).toBe(1);
  primary();
  pool.connect=original;
  const both=disablePriorityStores();
  expect((await job()).retryInvoiceSaved).toBe(1);
  both();
  await query("update accounting_periods set is_locked=false where id='lock'");
  const r=await PATCH(new Request('http://localhost/',{method:'PATCH',body:JSON.stringify({action:'cancel'})}),{params:{id:'retained'}});
  expect(r.status).toBe(200);
  const next=await job();
  const [row]=await query(`select status,recognition_retry_at is not null marker,revenue_recognized_at is null unrecognized,
    exists(select from idempotency_keys where agency_id='aa' and id='job:recognize-revenue:retained') as primary_saved,
    exists(select from agency_counters where agency_id='aa' and counter_type='job:revenue-retry-ms:retained') as backup_saved,
    (select count(*)::int from journal_entries where source='invoice_cancel' and source_id='retained') reversals
    from invoices where id='retained'`);
  report.retention={...row,recognized:next.recognized,errors:next.errors,skipped:next.skipped};
  expect(report.retention).toEqual({status:'cancelled',marker:true,unrecognized:true,primary_saved:true,backup_saved:true,
    reversals:1,recognized:0,errors:0,skipped:0});
});

if(mode.endsWith('fees')) it('replays the same retained fee after complete cancellation and keeps agencies separate',async()=>{
  const auth=await import('@/lib/api-auth');
  const session=vi.spyOn(auth,'verifyAuth');
  const results=report.fees=[];
  for(const agency of ['aa','bb']){
    session.mockResolvedValue({uid:'synthetic',agencyId:agency,role:'owner'});
    const id='full-'+agency;
    await seed(id,{paid:10000,status:'paid',agency});
    const body={bookingId:id,originalInvoiceId:id,reason:'fixture',idempotencyKey:'common',
      expectedCancelledHalalas:0,refundAmountHalalas:9500,cancellationFeeHalalas:500};
    const first=await req(refund,body);
    expect(first.status,JSON.stringify(first.body)).toBe(200);
    const remove=()=>query("delete from idempotency_keys where agency_id=$1 and id=$2 returning id",[agency,agency+'_processRefund_common']);
    expect(await remove()).toHaveLength(1);
    const replay=await req(refund,Object.fromEntries(Object.entries(body).reverse()));
    expect(replay).toEqual(first);
    expect(await remove()).toHaveLength(1);
    const altered=await req(refund,{...body,cancellationFeeHalalas:400});
    expect(altered.status).toBe(409);
    const [result]=await query(`select b.agency_id agency,b.status,i.paid_halalas::int retained,
      (select sum(amount_halalas)::int from payments where invoice_id=i.id) cash,
      (select count(*)::int from invoices where original_invoice_id=i.id) notes
      from invoices i join bookings b on b.id=i.booking_id where i.id=$1`,[id]);
    expect(result).toEqual({agency,status:'cancelled',retained:500,cash:-9500,notes:1});
    results.push({...result,replay:replay.status,altered:altered.status});
  }
  expect(await query("select count(distinct refund_key_digest)::int digests from invoices")).toEqual([{digests:2}]);
});
