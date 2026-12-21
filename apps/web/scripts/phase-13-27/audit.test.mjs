import {it,expect,vi} from 'vitest';
import {mode,query,report,seed} from '../phase-13-20/audit.test.mjs';

const control=mode.includes('_before_');
const auth=async()=>{
  const spy=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
  return (uid,agencyId='aa')=>spy.mockResolvedValue({uid,agencyId,role:'owner'});
};
const pay=async()=> (await import('@/app/api/payments/record/route')).POST;
const input=(id,key)=>({invoiceId:id,bookingId:id,paymentMethod:'bank_transfer',amountHalalas:1000,idempotencyKey:key});
async function send(fn,data,protocol,stamp,approved){
  const headers={'Content-Type':'application/json'};
  if(protocol)headers['X-Masarat-Delivery']=protocol;
  if(stamp)headers['X-Masarat-Generation']=stamp.generation;
  if(approved)headers['X-Masarat-Repeat']=stamp.generation;
  const res=await fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(data)}));
  return {status:res.status,body:await res.json()};
}
async function prepare(fn,request){
  const r=await send(fn,{request},'prepare');
  expect(r.status).toBe(200);
  expect(Object.keys(r.body).sort()).toEqual(['generation','requiresReview']);
  return r.body;
}
const ack=(fn,r)=>send(fn,{receipt:r.body.receipt},'ack');
const totals=async id=>(await query('select count(*)::int n, sum(amount_halalas)::int paid from payments where invoice_id=$1',[id]))[0];

for(const kind of ['legacy','v1','staff']){
  it('measures identical requests from '+kind,async()=>{
    const as=await auth(),fn=await pay();
    as('first');
    await seed(kind);
    const protocol=kind==='legacy'?undefined:kind==='staff'?'v2':'v1';
    const a=input(kind,kind+'-one'),b=input(kind,kind+'-two');
    const first=await send(fn,a,protocol,kind==='staff'?await prepare(fn,a):undefined);
    expect(first.status).toBe(200);
    if(protocol)expect((await ack(fn,first)).status).toBe(200);
    if(kind==='staff')as('second');
    const stamp=kind==='staff'?await prepare(fn,b):undefined;
    const result=await send(fn,b,protocol,stamp);
    report[kind]={status:result.status,...await totals(kind)};
    expect(report[kind]).toEqual(control?{status:200,n:2,paid:2000}:{status:409,n:1,paid:1000});
    if(control)return;
    expect(result.body.paymentId).toBeUndefined();
    expect(result.body.receipt).toBeUndefined();
    expect((await query("select id from idempotency_keys where id=$1",['aa_processPayment_'+b.idempotencyKey]))).toEqual([]);
    const review=await prepare(fn,b);
    expect(review.requiresReview).toBe(true);
    const second=await send(fn,b,'v2',review,true);
    expect(second.status).toBe(200);
    expect(second.body.paymentId).not.toBe(first.body.paymentId);
    expect(await totals(kind)).toEqual({n:2,paid:2000});
    as('first');
    const replay=await send(fn,a,protocol,kind==='staff'?await prepare(fn,a):undefined);
    expect(replay.body.paymentId).toBe(first.body.paymentId);
  });
}

it('does not expose a completed payment to another employee using the legacy format',async()=>{
  const fn=await pay(),as=await auth();
  await seed('scope');
  as('one');
  const a=input('scope','original');
  const first=await send(fn,a,'v1');
  as('two');
  const b=await send(fn,a);
  report.crossFormat={status:b.status,shared:b.body.paymentId===first.body.paymentId};
  expect(report.crossFormat).toEqual(control?{status:200,shared:true}:{status:409,shared:false});
});

if(!control){
  it('serializes two employees preparing before either posts, including two approvals',async()=>{
    const fn=await pay();
    const auth=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
    const as=uid=>auth.mockResolvedValue({uid,agencyId:'aa',role:'owner'});
    // Select identities at request entry so overlapping calls have independent auth contexts.
    const race=async (bodies,stamps,approved)=>{
      auth.mockImplementation(async req=>({uid:req.headers.get('x-test-actor'),agencyId:'aa',role:'owner'}));
      const results=await Promise.all(bodies.map(async(body,i)=>{
        const token=stamps[i].generation;
        const headers={'Content-Type':'application/json','X-Test-Actor':'op'+i,
          'X-Masarat-Delivery':'v2','X-Masarat-Generation':token};
        if(approved)headers['X-Masarat-Repeat']=token;
        const r=await fn(new Request('http://localhost/',{method:'POST',body:JSON.stringify(body),headers}));
        return {status:r.status,body:await r.json()};
      }));
      expect(results.map(r=>r.status).sort()).toEqual([200,409]);
      const loser=results.find(r=>r.status===409);
      expect(loser.body.receipt).toBeUndefined();
      expect(loser.body.paymentId).toBeUndefined();
      const winner=results.findIndex(r=>r.status===200);
      as('op'+winner);
      expect((await ack(fn,results[winner])).status).toBe(200);
    };
    for(let n=0;n<50;n++){
      const id='duo-'+n;
      await seed(id);
      for(const approved of [false,true]){
        const bodies=[0,1].map(i=>input(id,id+'-'+i+'-'+approved));
        const stamps=[];
        for(let i=0;i<2;i++){
          as('op'+i);
          const s=await prepare(fn,bodies[i]);
          expect(s.requiresReview).toBe(approved);
          stamps.push(s);
        }
        await race(bodies,stamps,approved);
        const expected=approved?2:1;
        expect(await totals(id)).toEqual({n:expected,paid:expected*1000});
      }
    }
    report.races={invoices:50,competitions:100,accepted:100,rejected:100};
  });

  it('rolls back the shared claim on refusal and scopes legacy keys',async()=>{
    const fn=await pay(),as=await auth();
    as('one');
    const attempt=input('rollback','rollback-1');
    expect((await send(fn,attempt)).status).toBe(404);
    await seed('rollback');
    expect((await prepare(fn,attempt)).requiresReview).toBe(false);
    const first=await send(fn,attempt);
    expect(first.status).toBe(200);
    expect(first.body.__actor).toBeUndefined();
    expect((await send(fn,attempt,'unknown')).status).toBe(400);
    as('two');
    expect((await send(fn,attempt)).status).toBe(409);
    const stamp=await prepare(fn,attempt);
    expect((await send(fn,attempt,'v2',stamp)).status).toBe(409);
    as('one');
    expect(await send(fn,attempt)).toEqual(first);
    expect(await totals('rollback')).toEqual({n:1,paid:1000});
  });

  it('refuses an older result with no recorded owner without rewriting its key',async()=>{
    const fn=await pay();
    const {fingerprint}=await import('@/lib/posting-delivery');
    const body=input('old','no-owner');
    const saved={paymentId:'old',hash:fingerprint(body)};
    await query("insert into idempotency_keys(id,agency_id,status,result) values ('aa_processPayment_no-owner','aa','complete',$1)",[saved]);
    const r=await send(fn,body);
    expect(r.status).toBe(409);
    expect(r.body.paymentId).toBeUndefined();
    expect(await query("select result from idempotency_keys where id='aa_processPayment_no-owner'")).toEqual([{result:saved}]);
  });
  for(const kind of ['direct','booking','refund','supplier']){
    it('blocks a cross-employee legacy retry of '+kind,async()=>{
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
      const as=await auth();
      as('first');
      const first=await send(fn,{...fields,idempotencyKey:'first-'+kind});
      expect(first.status).toBe(200);
      as('second');
      const next={...fields,idempotencyKey:'next-'+kind};
      const legacy=await send(fn,next,'v1');
      expect(legacy.status).toBe(409);
      expect(legacy.body.receipt).toBeUndefined();
      const s=await prepare(fn,next);
      expect(s.requiresReview).toBe(true);
      const repeat=await send(fn,next,'v2',s);
      expect(repeat.status).toBe(409);
      expect(repeat.body.error).toContain('مطابقة');
      report[kind]={v1:legacy.status,v2:repeat.status};
    });
  }
}
