import { expect, it, vi } from 'vitest';
import { seed, report, query } from '../phase-13-20/audit.test.mjs';

const send=(fn,body,headers={})=>fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(body)}));
const auth=async()=>vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
const employee=uid=>({uid,agencyId:'aa',role:'owner'});
const refundBody=id=>({originalInvoiceId:id,bookingId:id,refundAmountHalalas:1000,cancellationFeeHalalas:0,reason:'fixture',idempotencyKey:id});
const clear=async key=>expect(await query("delete from idempotency_keys where agency_id='aa' and id=$1 returning id",['aa_processRefund_'+key])).toHaveLength(1);
const paid=async id=>(await query('select count(*)::int n,sum(amount_halalas)::int total from payments where invoice_id=$1',[id]))[0];

it('keeps durable refund recovery with the creator after losing a primary key', async()=>{
  const {POST}=await import('@/app/api/refunds/process/route');
  const identity=await auth();
  const body=refundBody('durable');
  await seed('durable',{paid:8000});
  identity.mockResolvedValue(employee('creator'));
  const first=await send(POST,body);
  expect(first.status).toBe(200);
  const original=await first.json();
  await clear('durable');
  identity.mockResolvedValue(employee('colleague'));
  const other=await send(POST,body);
  const exposed=(await other.json()).creditNoteId===original.creditNoteId;
  identity.mockResolvedValue(employee('creator'));
  const own=await send(POST,body);
  report.recovery={other:other.status,exposed,own:own.status,matched:(await own.json()).creditNoteId===original.creditNoteId,...await paid('durable')};
  expect(report.recovery).toEqual({other:409,exposed:false,own:200,matched:true,n:1,total:-1000});
});

it('does not create new payment identities from ignored properties',async()=>{
  const {POST}=await import('@/app/api/payments/record/route');
  const identity=await auth();
  await seed('extra');
  vi.stubEnv('MASARAT_LEGACY_REVIEW','required');
  const body={invoiceId:'extra',bookingId:'extra',amountHalalas:1000,paymentMethod:'bank_transfer',idempotencyKey:'base'};
  identity.mockResolvedValue(employee('cashier'));
  expect((await send(POST,body)).status).toBe(200);
  identity.mockResolvedValue(employee('second'));
  const a=await send(POST,{...body,clientTime:1,idempotencyKey:'unexpected-a'});
  const b=await send(POST,{...body,clientTime:2,idempotencyKey:'unexpected-b'},{'X-Masarat-Delivery':'v1'});
  const request={...body,clientTime:3,idempotencyKey:'unexpected-c'};
  const prep=await send(POST,{request},{'X-Masarat-Delivery':'prepare'});
  const {generation}=await prep.json();
  const c=generation?await send(POST,request,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':generation}):prep;
  report.unexpected={statuses:[a.status,b.status,c.status],...await paid('extra')};
  expect(report.unexpected).toEqual({statuses:[400,400,400],n:1,total:1000});
});

it('restores only a matching receipt and leaves a newer identical refund pending',async()=>{
  const {POST}=await import('@/app/api/refunds/process/route');
  const identity=await auth();
  identity.mockResolvedValue(employee('first'));
  vi.stubEnv('MASARAT_LEGACY_REVIEW','required');
  const body=refundBody('pending');
  const v1={'X-Masarat-Delivery':'v1'};
  await seed('pending',{paid:8000});
  const initial=await (await send(POST,body,v1)).json();
  expect(initial.receipt).toBeTruthy();
  await clear('pending');
  const recovered=await (await send(POST,body,v1)).json();
  expect(recovered).toMatchObject({creditNoteId:initial.creditNoteId,recovered:true,receipt:initial.receipt});
  expect((await send(POST,{receipt:recovered.receipt},{'X-Masarat-Delivery':'ack'})).status).toBe(200);
  const request={...body,idempotencyKey:'next-pending'};
  const {generation,requiresReview}=await (await send(POST,{request},{'X-Masarat-Delivery':'prepare'})).json();
  expect(requiresReview).toBe(true);
  const second=await (await send(POST,request,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':generation,'X-Masarat-Repeat':generation})).json();
  expect(second.creditNoteId).toBeTruthy();
  expect(second.creditNoteId).not.toBe(initial.creditNoteId);
  await clear('pending');
  expect((await send(POST,{...body,refundAmountHalalas:1200},v1)).status).toBe(409);
  const old=await (await send(POST,body,v1)).json();
  expect(old.creditNoteId).toBe(initial.creditNoteId);
  expect(old.receipt).toBeUndefined();
  const newer=await (await send(POST,{...body,idempotencyKey:'alias'},v1)).json();
  expect(newer).toMatchObject({creditNoteId:second.creditNoteId,receipt:second.receipt,recovered:true});
  report.pending={restored:true,distinct:true,...await paid('pending')};
  expect(report.pending).toMatchObject({n:2,total:-2000});
});

it('arbitrates concurrent retries with missing primary rows, including a later policy change',async()=>{
  const {POST}=await import('@/app/api/refunds/process/route');
  const identity=await auth();
  identity.mockImplementation(async req=>employee(req.headers.get('x-test-actor')));
  const id='compete';
  const body=refundBody(id);
  await seed(id,{paid:8000});
  const submit=(uid,protocol)=>send(POST,body,{'x-test-actor':uid,...(protocol?{'X-Masarat-Delivery':protocol}:{})});
  const first=await (await submit('one')).json();
  expect(first.creditNoteId).toBeTruthy();
  for(let i=0;i<25;i++){
    await clear(id);
    vi.stubEnv('MASARAT_LEGACY_REVIEW',['required','compatibility','pilot','invalid'][i%4]);
    vi.stubEnv('MASARAT_LEGACY_REVIEW_AGENCIES',i%4===2?'aa':'');
    const pair=i%2?['one','two']:['two','one'];
    const responses=await Promise.all(pair.map(uid=>submit(uid,i%3?'v1':undefined)));
    const other=responses[pair.indexOf('two')], own=responses[pair.indexOf('one')];
    expect(other.status).toBe(409);
    expect(Object.keys(await other.json())).toEqual(['error']);
    expect(own.status).toBe(200);
    expect((await own.json()).creditNoteId).toBe(first.creditNoteId);
  }
  report.race={rounds:25,...await paid(id)};
  expect(report.race).toEqual({rounds:25,n:1,total:-1000});
});

it('rolls back unknown fields on all remaining delivery routes including nested line metadata',async()=>{
  const line={descriptionAr:'Test',quantity:1,unitPriceHalalas:1000};
  const cases=[
    [(await import('@/app/api/refunds/process/route')).POST,refundBody('unknown-refund')],
    [(await import('@/app/api/invoices/create/route')).POST,{bookingId:'test'}],
    [(await import('@/app/api/invoices/create-direct/route')).POST,{buyerNameAr:'Buyer',lines:[line]}],
    [(await import('@/app/api/supplier-payments/create/route')).POST,{payeeName:'Vendor',amountHalalas:1000,expenseCategory:'supplier',paymentMethod:'bank_transfer'}],
  ];
  const statuses=[];
  for(const [fn,request] of cases)statuses.push((await send(fn,{...request,clientTime:123,idempotencyKey:'unknown-'+statuses.length})).status);
  const direct=cases[2][0];
  const body={buyerNameAr:'Buyer',lines:[{...line,clientTime:123}],idempotencyKey:'unknown-nested'};
  statuses.push((await send(direct,body)).status);
  const [keys]=await query("select count(*)::int n from idempotency_keys where agency_id='aa' and (id like '%unknown-%' or id like '%unexpected-%')");
  report.rejected={statuses,keys:keys.n};
  expect(report.rejected).toEqual({statuses:[400,400,400,400,400],keys:0});
  expect((await send(direct,{...body,lines:[line]})).status).toBe(200);
});
