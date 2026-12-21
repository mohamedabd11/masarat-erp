import { afterEach, expect, it, vi } from 'vitest';
import { confirmDelivery, deliveryFetch } from '@/lib/confirm-delivery';

const path = '/api/payments/record';
const generation = 'b'.repeat(64);
const request = (idempotencyKey: string) => ({method:'POST',body:JSON.stringify({amountHalalas:1000,idempotencyKey})});
const receipt = 'a'.repeat(64)+'.'+'f'.repeat(64);
afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the observed generation through a network loss and a conflict', async () => {
  const send = vi.fn().mockResolvedValueOnce(Response.json({generation,requiresReview:false}))
    .mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(new Response('',{status:409}))
    .mockResolvedValueOnce(Response.json({success:true}));
  vi.stubGlobal('fetch',send);
  const options = request('held');
  await expect(deliveryFetch(path,options)).rejects.toThrow('lost');
  expect((await deliveryFetch(path,options)).status).toBe(409);
  expect((await deliveryFetch(path,options)).status).toBe(200);
  expect(send.mock.calls).toHaveLength(4);
  expect(JSON.parse(send.mock.calls[0]![1].body)).toEqual({request:JSON.parse(options.body)});
  for (const [,init] of send.mock.calls.slice(1)) {
    expect(init.headers.get('X-Masarat-Generation')).toBe(generation);
    expect(init.body).toBe(options.body);
  }
});

it('never posts when preparation fails or a server returns an unknown format',async()=>{
  const send=vi.fn().mockResolvedValueOnce(new Response('',{status:503})).mockResolvedValueOnce(Response.json({success:true}));
  vi.stubGlobal('fetch',send);
  expect((await deliveryFetch(path,request('blocked'))).status).toBe(503);
  await expect(deliveryFetch(path,request('blocked'))).rejects.toThrow();
  expect(send.mock.calls.map(([,init])=>init.headers.get('X-Masarat-Delivery'))).toEqual(['prepare','prepare']);
});

it('retries the receipt alone on transient failure and stops on confirmed receipt',async()=>{
  const alert=vi.fn();
  vi.stubGlobal('window',{alert});
  vi.stubGlobal('document',{documentElement:{lang:'ar'}});
  const send=vi.fn().mockResolvedValueOnce(new Response('',{status:503})).mockResolvedValueOnce(Response.json({success:true}));
  vi.stubGlobal('fetch',send);
  await confirmDelivery(path,'synthetic',{success:true,receipt,receiptNumber:'R-1'});
  expect(send).toHaveBeenCalledTimes(2);
  for(const [,init] of send.mock.calls){
    expect(init.headers['X-Masarat-Delivery']).toBe('ack');
    expect(JSON.parse(init.body)).toEqual({receipt});
  }
  expect(alert).not.toHaveBeenCalled();
});

it('does not resubmit on refusal and reports the original document',async()=>{
  const alert=vi.fn();
  vi.stubGlobal('window',{alert});
  vi.stubGlobal('document',{documentElement:{lang:'en'}});
  const send=vi.fn().mockResolvedValueOnce(new Response('',{status:403}));
  vi.stubGlobal('fetch',send);
  await confirmDelivery(path,'synthetic',{success:true,receipt,receiptNumber:'R-2'});
  expect(send).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith(expect.stringContaining('R-2'));
});

it.each([['ar','جديدة'],['en','NEW']])('requires intentional confirmation and binds retries to the same decision (%s)',async(lang,word)=>{
  const prompt=vi.fn().mockReturnValueOnce(null).mockReturnValueOnce('yes').mockReturnValueOnce(word);
  vi.stubGlobal('window',{prompt});
  vi.stubGlobal('document',{documentElement:{lang}});
  const submit=vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(Response.json({success:true}));
  const send=vi.fn(async(_path:string,init:RequestInit)=>{
    const h=new Headers(init.headers);
    if(h.get('X-Masarat-Delivery')==='prepare'){
      expect(h.has('X-Masarat-Repeat')).toBe(false);
      return Response.json({generation,requiresReview:true});
    }
    expect(h.get('X-Masarat-Repeat')).toBe(generation);
    return submit();
  });
  vi.stubGlobal('fetch',send);
  const options={...request('repeat-'+lang),headers:{'X-Masarat-Repeat':'inherited'}};
  for(let i=0;i<2;i++)await expect(deliveryFetch(path,options)).rejects.toThrow(lang==='ar'?'لم تُرسل':'No new');
  expect(submit).not.toHaveBeenCalled();
  await expect(deliveryFetch(path,options)).rejects.toThrow('lost');
  expect((await deliveryFetch(path,options)).status).toBe(200);
  expect(prompt).toHaveBeenCalledTimes(3);
  expect(prompt.mock.calls[0]?.[0]).toContain(word);
  expect(submit).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(5);
});

it('does not post against an old preparation server or without a review UI',async()=>{
  const send=vi.fn().mockResolvedValueOnce(Response.json({generation}))
    .mockResolvedValueOnce(Response.json({generation,requiresReview:true}));
  vi.stubGlobal('fetch',send);
  await expect(deliveryFetch(path,request('old-server'))).rejects.toThrow();
  await expect(deliveryFetch(path,request('no-review'))).rejects.toThrow();
  expect(send.mock.calls.map(([,init])=>init.headers.get('X-Masarat-Delivery'))).toEqual(['prepare','prepare']);
});
