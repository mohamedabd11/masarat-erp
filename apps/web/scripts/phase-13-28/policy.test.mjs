import { it, expect, vi } from 'vitest';
import { report, seed, query } from '../phase-13-20/audit.test.mjs';

// A modern sender cannot unilaterally opt an older receiver into enforcement.
for (const policy of ['compatibility','required']) {
  for (const client of ['headerless','v1']) {
    const id=policy+'-'+client;
    it('checks modern to '+client+' in '+policy+' mode', async()=>{
      vi.stubEnv('MASARAT_LEGACY_REVIEW',policy);
      await seed(id);
      const {POST}=await import('@/app/api/payments/record/route');
      const auth=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
      const send=(body,headers={})=>POST(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(body)}));
      const request={invoiceId:id,bookingId:id,amountHalalas:1000,paymentMethod:'bank_transfer',idempotencyKey:id+'1'};
      auth.mockResolvedValue({uid:'modern',agencyId:'aa',role:'owner'});
      const {generation,requiresReview}=await (await send({request},{'X-Masarat-Delivery':'prepare'})).json();
      expect(requiresReview).toBe(false);
      const first=await send(request,{'X-Masarat-Delivery':'v2','X-Masarat-Generation':generation});
      expect(first.status).toBe(200);
      const {receipt,paymentId}=await first.json();
      expect((await send({receipt},{'X-Masarat-Delivery':'ack'})).status).toBe(200);
      auth.mockResolvedValue({uid:'legacy',agencyId:'aa',role:'owner'});
      const headers=client==='v1'?{'X-Masarat-Delivery':'v1'}:{};
      const replay=await send(request,headers);
      expect(replay.status).toBe(409);
      expect(Object.keys(await replay.json())).toEqual(['error']);
      const other=await send({...request,idempotencyKey:id+'2'},headers);
      const result=await other.json();
      expect(result.paymentId).not.toBe(paymentId);
      const [row]=await query('select count(*)::int n,sum(amount_halalas)::int paid from payments where invoice_id=$1',[id]);
      report[id]={sameKey:replay.status,newKey:other.status,...row};
      expect(report[id]).toEqual(policy==='required'?
        {sameKey:409,newKey:409,n:1,paid:1000}:{sameKey:409,newKey:200,n:2,paid:2000});
      if(other.ok && client==='v1'){
        expect((await send({receipt:result.receipt},{'X-Masarat-Delivery':'ack'})).status).toBe(200);
      }
    });
  }
}
