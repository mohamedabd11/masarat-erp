import {expect,it,vi} from 'vitest';
import {mode,query,report,seed} from '../phase-13-20/audit.test.mjs';

async function send(fn,body,protocol,stamp,approval){
  const headers={'Content-Type':'application/json','X-Masarat-Delivery':protocol};
  if(approval)headers['X-Masarat-Repeat']=approval;
  if(stamp)headers['X-Masarat-Generation']=stamp;
  const res=await fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(body)}));
  return {status:res.status,body:await res.json()};
}
async function prepare(fn,request){
  const answer=await send(fn,{request},'prepare');
  expect(answer.status,JSON.stringify(answer.body)).toBe(200);
  expect(answer.body.generation).toMatch(/^[0-9a-f]{64}$/);
  return answer.body.generation;
}
const ack=(fn,receipt)=>send(fn,{receipt},'ack');
const payment=(invoiceId,key,amount=1000)=>({invoiceId,bookingId:invoiceId,amountHalalas:amount,
  paymentMethod:'bank_transfer',idempotencyKey:key});
const pay=async()=> (await import('@/app/api/payments/record/route')).POST;
const totals=async id=>(await query('select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id=$1',[id]))[0];

it('measures the existing v1 boundary for an unseen key arriving after acknowledgement',async()=>{
  const fn=await pay();
  await seed('control');
  const delayed=payment('control','delayed-v1');
  const first=await send(fn,payment('control','first-v1'),'v1');
  expect(first.status).toBe(200);
  await ack(fn,first.body.receipt);
  const second=await send(fn,delayed,'v1');
  report.legacy={status:second.status,...await totals('control')};
  expect(report.legacy).toEqual({status:200,n:2,paid:2000});
});
if(!mode.includes('_control_')){
  it('blocks a delayed unposted attempt, replays both aliases and permits a new generation',async()=>{
    const fn=await pay();
    await seed('guard');
    const bodies=['g1','g2','g3'].map(k=>payment('guard',k));
    const stamps=await Promise.all(bodies.map(b=>prepare(fn,b)));
    expect((await totals('guard')).n).toBe(0);
    const [a,b]=await Promise.all(bodies.slice(0,2).map((body,i)=>send(fn,body,'v2',stamps[i])));
    expect([a.status,b.status]).toEqual([200,200]);
    expect(a.body.paymentId).toBe(b.body.paymentId);
    expect([a.body.recovered,b.body.recovered].sort()).toEqual([false,true]);
    await Promise.all([ack(fn,a.body.receipt),ack(fn,b.body.receipt)]);
    const delayed=await send(fn,bodies[2],'v2',stamps[2]);
    report.delayed={status:delayed.status,...await totals('guard')};
    expect(report.delayed).toEqual({status:409,n:1,paid:1000});
    for(const i of [0,1]){
      const old=await send(fn,bodies[i],'v2',stamps[i]);
      expect(old.body).toMatchObject({paymentId:a.body.paymentId,recovered:true});
    }
    const fresh=payment('guard','g4');
    const current=await prepare(fn,fresh);
    await ack(fn,a.body.receipt);
    const next=await send(fn,fresh,'v2',current,current);
    expect(next.status).toBe(200);
    expect(next.body.paymentId).not.toBe(a.body.paymentId);
    expect((await send(fn,bodies[2],'v2',stamps[2])).status).toBe(409);
    report.separate=await totals('guard');
    expect(report.separate).toEqual({n:2,paid:2000});
  });
  it('rejects invalid, changed and cross-operator snapshots before any financial callback',async()=>{
    const fn=await pay();
    await seed('scope');
    const body=payment('scope','s1');
    const token=await prepare(fn,body);
    const before=await query("select count(*)::int n from idempotency_keys");
    expect((await send(fn,body,'v2')).status).toBe(400);
    expect((await send(fn,{...body,amountHalalas:1200},'v2',token)).status).toBe(409);
    expect((await send(fn,{...body,idempotencyKey:'s2'},'v2',token)).status).toBe(409);
    const session=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
    session.mockResolvedValue({uid:'other',agencyId:'aa',role:'owner'});
    expect((await send(fn,body,'v2',token)).status).toBe(409);
    session.mockResolvedValue({uid:'other',agencyId:'bb',role:'owner'});
    expect((await send(fn,body,'v2',token)).status).toBe(409);
    expect(await query("select count(*)::int n from idempotency_keys")).toEqual(before);
    expect((await totals('scope')).n).toBe(0);
  });
  it('keeps a lost acknowledgement recoverable across protocols and respects a v1 confirmation',async()=>{
    const fn=await pay();
    await seed('mixed');
    const second=payment('mixed','m2');
    const stamp=await prepare(fn,second);
    const a=await send(fn,payment('mixed','m1'),'v1');
    const b=await send(fn,second,'v2',stamp);
    expect(b.body).toMatchObject({recovered:true,paymentId:a.body.paymentId});
    const late=payment('mixed','m3');
    const previous=await prepare(fn,late);
    await ack(fn,a.body.receipt);
    expect((await send(fn,late,'v2',previous)).status).toBe(409);
    expect(await totals('mixed')).toEqual({n:1,paid:1000});
  });
}

if(!mode.includes('_control_')){
  for(const kind of ['direct','booking','refund','supplier']){
    it('preserves one posting after confirmation for '+kind,async()=>{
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
      const bodies=[1,2,3].map(n=>({...fields,idempotencyKey:kind+n}));
      const tokens=await Promise.all(bodies.map(body=>prepare(fn,body)));
      const first=await send(fn,bodies[0],'v2',tokens[0]);
      expect(first.status,JSON.stringify(first.body)).toBe(200);
      const alias=await send(fn,bodies[1],'v2',tokens[1]);
      expect(alias.body).toMatchObject({recovered:true,receipt:first.body.receipt});
      expect((await ack(fn,alias.body.receipt)).status).toBe(200);
      const late=await send(fn,bodies[2],'v2',tokens[2]);
      const table=kind==='supplier'?'supplier_payments':kind==='refund'?'payments':'invoices';
      const clause=kind==='booking'?"booking_id='trip'":kind==='direct'?'booking_id is null':
        kind==='refund'?"invoice_id='refund'":"payee_name='Vendor'";
      const [row]=await query('select count(*)::int n from '+table+' where '+clause);
      report[kind]={late:late.status,posted:row.n};
      expect(report[kind]).toEqual({late:409,posted:1});
    });
  }

  it('serializes confirmation with a competing first arrival across 100 invoices',async()=>{
    const fn=await pay();
    report.races={recovered:0,blocked:0};
    for(let i=0;i<100;i++){
      const id='race-'+i;
      await seed(id);
      const first=payment(id,id+'-first'),other=payment(id,id+'-other');
      const [tokenA,tokenB]=await Promise.all([prepare(fn,first),prepare(fn,other)]);
      const a=await send(fn,first,'v2',tokenA);
      expect(a.status).toBe(200);
      const confirm=()=>ack(fn,a.body.receipt);
      const compete=()=>send(fn,other,'v2',tokenB);
      const pair=await Promise.all((i%2?[confirm,compete]:[compete,confirm]).map(action=>action()));
      expect(pair[i%2?0:1].status).toBe(200);
      const b=pair[i%2?1:0];
      if(b.status===200){
        expect(b.body).toMatchObject({paymentId:a.body.paymentId,recovered:true});
        report.races.recovered++;
      }else{
        expect(b.status).toBe(409);
        report.races.blocked++;
      }
      expect(await totals(id)).toEqual({n:1,paid:1000});
    }
    expect(report.races.recovered+report.races.blocked).toBe(100);
  });
}
