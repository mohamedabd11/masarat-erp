import { it, expect, vi } from 'vitest';
import { report, seed } from '../phase-13-20/audit.test.mjs';

const fixtures = {
  direct: {buyerNameAr:'Buyer',lines:[{quantity:1,unitPriceHalalas:1000,descriptionAr:'Service'}]},
  booking: {bookingId:'trip'},
  refund: {originalInvoiceId:'refund',bookingId:'refund',refundAmountHalalas:1000,cancellationFeeHalalas:0,reason:'fixture'},
  supplier: {payeeName:'Vendor',amountHalalas:1000,expenseCategory:'supplier',paymentMethod:'bank_transfer'},
};
for(const [kind,fields] of Object.entries(fixtures)){
  it('requires modern review after a compatibility posting for '+kind, async()=>{
    expect(process.env.MASARAT_LEGACY_REVIEW).toBe('compatibility');
    if(kind==='booking'){
      const {db}=await import('@/lib/db');
      const {bookings,bookingLines}=await import('@/lib/schema');
      await db.insert(bookings).values({id:'trip',agencyId:'aa',bookingNumber:'Trip',serviceType:'package',totalPriceHalalas:1000});
      await db.insert(bookingLines).values({id:'tripline',agencyId:'aa',bookingId:'trip',serviceType:'package',
        description:'Package',revenueModel:'principal',vatCategory:'Z',vatRateBps:0,vatHalalas:0,
        unitPriceExclVatHalalas:1000,totalPriceExclVatHalalas:1000});
    }
    if(kind==='refund')await seed('refund',{paid:7000});
    const {POST}=await ({
      direct:()=>import('@/app/api/invoices/create-direct/route'),
      booking:()=>import('@/app/api/invoices/create/route'),
      refund:()=>import('@/app/api/refunds/process/route'),
      supplier:()=>import('@/app/api/supplier-payments/create/route'),
    })[kind]();
    const send=(body,headers={})=>POST(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(body)}));
    const auth=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
    auth.mockResolvedValue({uid:'old',agencyId:'aa',role:'owner'});
    expect((await send({...fields,idempotencyKey:kind+'A'})).status).toBe(200);
    auth.mockResolvedValue({uid:'new',agencyId:'aa',role:'owner'});
    const request={...fields,idempotencyKey:kind+'B'};
    const review=await (await send({request},{'X-Masarat-Delivery':'prepare'})).json();
    expect(review.requiresReview).toBe(true);
    const response=await send(request,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':review.generation});
    expect(response.status).toBe(409);
    expect(Object.keys(await response.json())).toEqual(['error']);
    report[kind]={review:review.requiresReview,status:response.status};
  });
}
