import {it,expect,vi} from 'vitest';
import {setTimeout as pause} from 'node:timers/promises';
import {pool,query,mode,report,seed} from '../phase-13-20/audit.test.mjs';

const call=(fn,body,headers={})=>fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(body)}));
const job=(fn,token)=>fn(new Request('http://localhost/',{headers:{authorization:'Bearer '+token}}));
const payment=(id,key)=>({invoiceId:id,bookingId:id,amountHalalas:1000,paymentMethod:'bank_transfer',idempotencyKey:key});

it('does not silently downgrade an invalid legacy setting',async()=>{
  const {POST}=await import('@/app/api/payments/record/route');
  await seed('typo');
  const a=payment('typo','first');
  expect((await call(POST,a)).status).toBe(200);
  vi.stubEnv('MASARAT_LEGACY_REVIEW','requird');
  const b=await call(POST,payment('typo','second'));
  const c=await call(POST,payment('typo','third'),{'X-Masarat-Delivery':'v1'});
  const [row]=await query("select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id='typo'");
  report.invalid={headerless:b.status,v1:c.status,...row};
  expect(report.invalid).toEqual({headerless:503,v1:503,n:1,paid:1000});
  expect((await call(POST,a)).status).toBe(200);
  expect(await query("select id from idempotency_keys where id in ('aa_processPayment_second','aa_processPayment_third')")).toEqual([]);
});

it('rechecks active, expiry and deletion at write time and counts only one winner',async()=>{
  // Observe the original asynchronous logger without replacing its writes.
  const eventsLog=vi.spyOn(await import('@/lib/travel-event-log'),'logTravelEvent');
  const {GET}=await import('@/app/api/jobs/expire-pnrs/route');
  const token=crypto.randomUUID();
  vi.stubEnv('CRON_SECRET',token);
  await query(`insert into pnr_records(id,agency_id,pnr_code,expires_at)
    select id,case when id='due' then 'bb' else 'aa' end,id,now()-interval '1 hour'
    from unnest(array['issued','extended','removed','due']) id`);
  const writer=await pool.connect();
  const jobs=[];
  let observed=0;
  try{
    await writer.query('begin');
    await writer.query("select id from pnr_records for update");
    await writer.query("update pnr_records set status='ticketed' where id='issued'");
    await writer.query("update pnr_records set expires_at=now()+interval '1 day' where id='extended'");
    await writer.query("update pnr_records set deleted_at=now() where id='removed'");
    jobs.push(job(GET,token),job(GET,token));
    for(let i=0;i<250;i++){
      const [r]=await query(`select count(*)::int n from pg_stat_activity where datname=current_database()
        and wait_event_type='Lock' and query ilike 'update%pnr_records%'`);
      if((observed=r.n)===2)break;
      await pause(20);
    }
    await writer.query('commit');
  }finally{writer.release(true)}
  const results=await Promise.all(jobs.map(async p=>(await (await p).json()).expired));
  const rows=await query('select id,status from pnr_records order by id');
  await Promise.all(eventsLog.mock.results.map(r=>r.value));
  const events=await query("select resource_id,count(*)::int n from travel_events where event_type='pnr_expired' group by resource_id order by resource_id");
  report.expiry={observed,results:results.sort(),rows,events};
  expect(observed).toBe(2);
  expect(results).toEqual([0,1]);
  expect(rows.map(r=>r.status)).toEqual(['expired','active','ticketed','active']);
  expect(events).toEqual([{resource_id:'due',n:1}]);
  expect((await (await job(GET,token)).json()).expired).toBe(0);
});

if(mode.endsWith('_history')){
  it('checks archived payment clients with the real 409 handler and local ledger',async()=>{
    const {default:exercise}=await import('./history.cjs');
    const {POST}=await import('@/app/api/payments/record/route');
    const auth=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
    vi.stubEnv('MASARAT_LEGACY_REVIEW','pilot');
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES','aa');
    report.browser=await exercise(async(id,body,protocol,first)=>{
      expect(body.invoiceId).toBe(id);
      expect(body.amountHalalas).toBe(1000);
      if(first){
        await seed(id);
        auth.mockResolvedValue({uid:'modern',agencyId:'aa',role:'owner'});
        const request={...body,idempotencyKey:'modern-'+id};
        const {generation}=await (await call(POST,{request},{'X-Masarat-Delivery':'prepare'})).json();
        const posted=await call(POST,request,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':generation});
        expect(posted.status).toBe(200);
        const {receipt}=await posted.json();
        expect((await call(POST,{receipt},{'X-Masarat-Delivery':'ack'})).status).toBe(200);
      }
      auth.mockResolvedValue({uid:'old',agencyId:'aa',role:'owner'});
      return call(POST,body,protocol?{'X-Masarat-Delivery':protocol}:{});
    },async(id,outcome)=>{
      expect(outcome).toMatchObject({success:false,faults:[],stable:true,statuses:[409,409],
        protocols:[outcome.expected,outcome.expected]});
      expect(await query('select paid_halalas::int paid from invoices where id=$1',[id])).toEqual([{paid:1000}]);
    });
    expect(report.browser).toHaveLength(8);
  });
}

if(mode.endsWith('_guard')&&!mode.includes('_before_')){
  for(const protocol of ['headerless','v1']){
    it('scopes '+protocol+' enforcement and preserves recovery across rollback and TTL',async()=>{
      const {POST}=await import('@/app/api/payments/record/route');
      const auth=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
      const headers=protocol==='v1'?{'X-Masarat-Delivery':'v1'}:{};
      const rows=[];
      for(const agency of ['aa','bb']){
        const id=protocol+'-'+agency;
        await seed(id,{agency});
        auth.mockResolvedValue({agencyId:agency,uid:'modern',role:'owner'});
        const a=payment(id,id+'1');
        const {generation}=await (await call(POST,{request:a},{'X-Masarat-Delivery':'prepare'})).json();
        const original=await call(POST,a,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':generation});
        expect(original.status).toBe(200);
        const {receipt,paymentId}=await original.json();
        expect((await call(POST,{receipt},{'X-Masarat-Delivery':'ack'})).status).toBe(200);
        await query("update idempotency_keys set expires_at=now()-interval '2 days' where id=$1",
          [agency+'_processPayment_'+a.idempotencyKey]);
        vi.stubEnv('MASARAT_LEGACY_REVIEW','pilot');
        vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES','aa, bb-other');
        const recovered=await call(POST,a,headers);
        expect((await recovered.json()).paymentId).toBe(paymentId);
        auth.mockResolvedValue({agencyId:agency,uid:'old',role:'owner'});
        expect((await call(POST,a,headers)).status).toBe(409);
        const b=payment(id,id+'2');
        const second=await call(POST,b,{...headers,'X-Agency-Id':agency==='aa'?'bb':'aa'});
        expect(second.status).toBe(agency==='aa'?409:200);
        if(second.status===409)expect(Object.keys(await second.json())).toEqual(['error']);
        const [row]=await query('select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id=$1',[id]);
        const n=agency==='aa'?1:2;
        expect(row).toEqual({n,paid:n*1000});
        rows.push({agency,status:second.status,...row});
        if(agency==='bb'&&protocol==='v1'){
          vi.stubEnv('MASARAT_LEGACY_REVIEW','invalid');
          const alias=await call(POST,payment(id,id+'3'),headers);
          expect(alias.status).toBe(200);
          expect((await alias.json()).recovered).toBe(true);
        }
        vi.stubEnv('MASARAT_LEGACY_REVIEW','compatibility');
        vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES','');
        auth.mockResolvedValue({agencyId:agency,uid:'modern',role:'owner'});
        expect((await (await call(POST,a,headers)).json()).paymentId).toBe(paymentId);
      }
      report[protocol]=rows;
    });
  }

  it('serializes parallel new legacy keys across employees in a pilot',async()=>{
    vi.stubEnv('MASARAT_LEGACY_REVIEW','pilot');
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES','aa');
    const {POST}=await import('@/app/api/payments/record/route');
    vi.spyOn(await import('@/lib/api-auth'),'verifyAuth').mockImplementation(async r=>({
      agencyId:'aa',uid:r.headers.get('x-actor'),role:'owner',
    }));
    for(let i=0;i<50;i++){
      const id='try-'+i;
      await seed(id);
      const pair=await Promise.all([
        call(POST,payment(id,id+'a'),{'x-actor':'one'}),
        call(POST,payment(id,id+'b'),{'x-actor':'two','X-Masarat-Delivery':'v1'}),
      ]);
      expect(pair.map(x=>x.status).sort()).toEqual([200,409]);
    }
    const [metrics]=await query("select count(*)::int n,sum(amount_halalas)::int paid,count(distinct invoice_id)::int docs from payments where invoice_id like 'try-%'");
    expect(metrics).toEqual({n:50,paid:50000,docs:50});
    report.races=metrics;
  });

  it('checks cron authorization and bundled daily tasks on the same database',async()=>{
    const routes=[
      (await import('@/app/api/jobs/expire-pnrs/route')).GET,
      (await import('@/app/api/jobs/reconcile-pending-tickets/route')).GET,
      (await import('@/app/api/jobs/recognize-revenue/route')).GET,
      (await import('@/app/api/jobs/generate-recurring-invoices/route')).GET,
    ];
    const token=crypto.randomUUID();
    const denied=[];
    for(const run of routes){
      vi.stubEnv('CRON_SECRET','');
      denied.push((await job(run,token)).status);
      vi.stubEnv('CRON_SECRET',token);
      denied.push((await job(run,'invalid')).status);
    }
    expect(denied).toEqual(Array(8).fill(401));
    const shared=await job(routes[1],token);
    expect(shared.status).toBe(200);
    const result=await shared.json();
    expect(result.recurring.errors).toBe(0);
    expect(result.revenueRecognition.errors).toBe(0);
    expect(result.overdueInstallments.errors).toBe(0);
    const recognized=result.revenueRecognition.recognized;
    expect(recognized).toBeGreaterThan(0);
    const next=await job(routes[2],token);
    expect(next.status).toBe(200);
    expect((await next.json()).recognized).toBe(0);
    expect((await job(routes[3],token)).status).toBe(200);
    report.cron={denied:denied.length,recognized,second:0};
  });
}
