// Exercise the actual HTTP clients with a synthetic transport only. No socket or credentials.
import {afterEach,expect,it,vi} from 'vitest';
import {clearInvoice,reportInvoice} from '@masarat/zatca';
import {checkRateLimit} from '@/lib/rate-limit';

afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs()});
const payload={invoiceHash:'synthetic',uuid:'00000000-0000-4000-8000-000000000001',invoice:'PHRlc3QvPg=='};
for(const [path,submit] of [['clearance',clearInvoice],['reporting',reportInvoice]]){
  it('addresses only the simulation '+path+' route and preserves the request',async()=>{
    const reply={validationResults:{status:'PASS'}};
    const transport=vi.fn(async()=>Response.json(reply));
    vi.stubGlobal('fetch',transport);
    expect(await submit(payload,'fixture','fixture','simulation')).toEqual(reply);
    expect(transport).toHaveBeenCalledTimes(1);
    const [url,init]=transport.mock.calls[0];
    expect(url).toBe('https://gw-fatoora.zatca.gov.sa/e-invoicing/simulation/invoices/'+path+'/single');
    expect(init.method).toBe('POST');
    expect(init.headers['Accept-Version']).toBe('V2');
    expect(JSON.parse(init.body)).toEqual(payload);
  });
  it('propagates a '+path+' service outage without resubmission',async()=>{
    const transport=vi.fn(async()=>new Response('offline',{status:503}));
    vi.stubGlobal('fetch',transport);
    await expect(submit(payload,'fixture','fixture','simulation')).rejects.toThrow('503');
    expect(transport).toHaveBeenCalledTimes(1);
  });
}
it('checks the financial rate threshold using the Redis pipeline response',async()=>{
  vi.stubEnv('UPSTASH_REDIS_REST_URL','https://redis.invalid');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN','fixture');
  let count=19;
  const transport=vi.fn(async()=>Response.json([{result:++count},{result:0},{result:40}]));
  vi.stubGlobal('fetch',transport);
  const at=await checkRateLimit('fixture','financial');
  const over=await checkRateLimit('fixture','financial');
  expect(at).toMatchObject({limit:20,success:true,remaining:0});
  expect(over).toMatchObject({success:false,remaining:0});
  expect(transport).toHaveBeenCalledTimes(2);
  for(const [url,init] of transport.mock.calls){
    expect(url).toBe('https://redis.invalid/pipeline');
    const key='rate_limit:financial:fixture';
    expect(JSON.parse(init.body)).toEqual([['INCR',key],['EXPIRE',key,60,'NX'],['TTL',key]]);
  }
});
