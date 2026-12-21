import {expect,it,vi} from 'vitest';
import {mode,query,report,seed} from '../phase-13-20/audit.test.mjs';

const payment=(id,key)=>({invoiceId:id,bookingId:id,amountHalalas:1000,paymentMethod:'bank_transfer',idempotencyKey:key});
const pay=async()=> (await import('@/app/api/payments/record/route')).POST;
async function send(fn,data,protocol,generation,approval){
  const headers={'Content-Type':'application/json','X-Masarat-Delivery':protocol};
  if(generation)headers['X-Masarat-Generation']=generation;
  if(approval)headers['X-Masarat-Repeat']=approval;
  const res=await fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(data)}));
  return {status:res.status,...await res.json()};
}
const prepare=(fn,request)=>send(fn,{request},'prepare');
const post=(fn,body,stamp,approval)=>send(fn,body,'v2',stamp.generation,approval);
const ack=(fn,receipt)=>send(fn,{receipt},'ack');
const totals=async id=>(await query('select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id=$1',[id]))[0];
const before=mode.includes('_before_');
async function original(fn,body){
  const stamp=await prepare(fn,body);
  const first=await post(fn,body,stamp);
  expect(first.status).toBe(200);
  expect((await ack(fn,first.receipt)).status).toBe(200);
  return first;
}

if(mode.endsWith('_repeat')){
  it('measures a fresh preparation from another device after the first receipt was acknowledged',async()=>{
    const fn=await pay();
    await seed('late');
    const first=await original(fn,payment('late','first'));
    const b=payment('late','device2');
    const stamp=await prepare(fn,b);
    const second=await post(fn,b,stamp);
    report.fresh={status:second.status,...await totals('late')};
    expect(report.fresh).toEqual(before?{status:200,n:2,paid:2000}:{status:409,n:1,paid:1000});
    if(before)return;
    expect(stamp.requiresReview).toBe(true);
    expect(await query("select id from idempotency_keys where id='aa_processPayment_device2'")).toEqual([]);
    const same=payment('late','first');
    const replay=await prepare(fn,same);
    expect(replay.requiresReview).toBe(false);
    expect(await post(fn,same,replay)).toMatchObject({paymentId:first.paymentId,recovered:true});
    expect((await post(fn,b,stamp,replay.generation)).status).toBe(409);
    const approved=await post(fn,b,stamp,stamp.generation);
    expect(approved.status).toBe(200);
    expect(approved.paymentId).not.toBe(first.paymentId);
    const alias=payment('late','alias');
    const pending=await prepare(fn,alias);
    expect(pending.requiresReview).toBe(false);
    expect(await post(fn,alias,pending)).toMatchObject({recovered:true,paymentId:approved.paymentId});
    expect((await ack(fn,approved.receipt)).status).toBe(200);
    expect(await post(fn,b,stamp,stamp.generation)).toMatchObject({paymentId:approved.paymentId,recovered:true});
    report.intended=await totals('late');
    expect(report.intended).toEqual({n:2,paid:2000});
  });
}

if(mode.endsWith('_speed')){
  it('compares preparation and round trips for fresh keys on the same workload',async()=>{
    const fn=await pay();
    const samples={prepare:[],post:[],ack:[],repeatPrepare:[],repeatPost:[]};
    const measure=async(step,task,record)=>{
      const t=performance.now();
      const result=await task();
      if(record)samples[step].push(performance.now()-t);
      return result;
    };
    const batch=async(start,record)=>{
      const ids=Array.from({length:5},(_,i)=>'speed-'+(start+i));
      await Promise.all(ids.map(id=>seed(id)));
      await Promise.all(ids.map(async id=>{
        const a=payment(id,id+'-first'), b=payment(id,id+'-next');
        const s=await measure('prepare',()=>prepare(fn,a),record);
        const first=await measure('post',()=>post(fn,a,s),record);
        expect(first.status).toBe(200);
        expect((await measure('ack',()=>ack(fn,first.receipt),record)).status).toBe(200);
        const t=await measure('repeatPrepare',()=>prepare(fn,b),record);
        const second=await measure('repeatPost',()=>post(fn,b,t,t.generation),record);
        expect(second.status).toBe(200);
      }));
    };
    await batch(-5,false);
    for(let i=0;i<200;i+=5)await batch(i,true);
    report.ms={};
    for(const [name,times] of Object.entries(samples)){
      times.sort((a,b)=>a-b);
      report.ms[name]={n:times.length,p50:times[99],p95:times[189],max:times[199]};
    }
    report.samples=samples;
    const [row]=await query("select count(*)::int docs,count(*) filter(where paid_halalas<>2000)::int broken from invoices where id like 'speed-%'");
    expect(row).toEqual({docs:205,broken:0});
  });
}

if(mode.endsWith('_repeat') && !before){
  it('requires review even for a historical cleared slot that predates counters',async()=>{
    const fn=await pay();
    const intent=payment('historical','original');
    await seed('historical');
    // Model exactly the cleared slot shape of 13.24 without removing any key or counter.
    const {fingerprint}=await import('@/lib/posting-delivery');
    const {idempotencyKey,...values}=intent;
    const id='delivery:v1:'+fingerprint(['aa','synthetic','processPayment',fingerprint(values)]);
    await query("insert into idempotency_keys(id,agency_id,status,result) values ($1,'aa','complete',null)",[id]);
    const stamp=await prepare(fn,intent);
    expect(stamp.requiresReview).toBe(true);
    expect((await post(fn,intent,stamp)).status).toBe(409);
    expect((await totals('historical')).n).toBe(0);
  });

  it('serializes approved independent postings, rejects stale decisions and isolates users',async()=>{
    const fn=await pay();
    await seed('parallel');
    await original(fn,payment('parallel','base'));
    const bodies=Array.from({length:12},(_,i)=>payment('parallel','choice-'+i));
    const stamps=await Promise.all(bodies.map(b=>prepare(fn,b)));
    expect(stamps.every(s=>s.requiresReview)).toBe(true);
    const session=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
    for(const [agencyId,uid] of [['aa','other'],['bb','synthetic']]){
      session.mockResolvedValue({uid,agencyId,role:'owner'});
      expect((await prepare(fn,bodies[0])).requiresReview).toBe(agencyId==='aa');
      expect((await post(fn,bodies[0],stamps[0],stamps[0].generation)).status).toBe(409);
    }
    session.mockRestore();
    const group=await Promise.all(bodies.slice(0,11).map((b,i)=>post(fn,b,stamps[i],stamps[i].generation)));
    expect(group.every(r=>r.status===200)).toBe(true);
    expect(new Set(group.map(r=>r.paymentId)).size).toBe(1);
    expect(group.filter(r=>!r.recovered)).toHaveLength(1);
    expect((await ack(fn,group[0].receipt)).status).toBe(200);
    expect((await post(fn,bodies[11],stamps[11],stamps[11].generation)).status).toBe(409);
    report.parallel=await totals('parallel');
    expect(report.parallel).toEqual({n:2,paid:2000});
  });
  for(const kind of ['direct','booking','refund','supplier']){
    it('blocks a freshly prepared unapproved duplicate of '+kind,async()=>{
      const fn=kind==='direct'?(await import('@/app/api/invoices/create-direct/route')).POST:
        kind==='booking'?(await import('@/app/api/invoices/create/route')).POST:
        kind==='refund'?(await import('@/app/api/refunds/process/route')).POST:
        (await import('@/app/api/supplier-payments/create/route')).POST;
      if(kind==='booking'){
        const {db}=await import('@/lib/db');
        const {bookings,bookingLines}=await import('@/lib/schema');
        await db.insert(bookings).values({id:'trip',agencyId:'aa',bookingNumber:'Trip',serviceType:'package',totalPriceHalalas:1000});
        await db.insert(bookingLines).values({id:'tripline',agencyId:'aa',bookingId:'trip',serviceType:'package',
          description:'Package',revenueModel:'principal',vatCategory:'Z',vatRateBps:0,vatHalalas:0,
          unitPriceExclVatHalalas:1000,totalPriceExclVatHalalas:1000});
      }
      if(kind==='refund')await seed('refund',{paid:7000});
      const fields=kind==='booking'?{bookingId:'trip'}:
        kind==='direct'?{buyerNameAr:'Buyer',lines:[{quantity:1,unitPriceHalalas:1000,descriptionAr:'Service'}]}:
        kind==='refund'?{originalInvoiceId:'refund',bookingId:'refund',refundAmountHalalas:1000,cancellationFeeHalalas:0,reason:'fixture'}:
        {payeeName:'Vendor',amountHalalas:1000,expenseCategory:'supplier',paymentMethod:'bank_transfer'};
      await original(fn,{...fields,idempotencyKey:kind+'-original'});
      const repeat={...fields,idempotencyKey:kind+'-other'};
      const stamp=await prepare(fn,repeat);
      expect(stamp.requiresReview).toBe(true);
      expect(Object.keys(stamp).sort()).toEqual(['generation','requiresReview','status']);
      const res=await post(fn,repeat,stamp);
      expect(res.status).toBe(409);
      expect(res.error).toContain('مطابقة');
      const table=kind==='supplier'?'supplier_payments':kind==='refund'?'payments':'invoices';
      const clause=kind==='booking'?"booking_id='trip'":kind==='direct'?'booking_id is null':
        kind==='refund'?"invoice_id='refund'":"payee_name='Vendor'";
      const [row]=await query('select count(*)::int n from '+table+' where '+clause);
      report[kind]={status:res.status,posted:row.n};
      expect(row.n).toBe(1);
    });
  }
}
