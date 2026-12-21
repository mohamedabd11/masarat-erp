import {it,expect,vi} from 'vitest';
const {send,confirm}=vi.hoisted(()=>({send:vi.fn(),confirm:vi.fn()}));
vi.mock('firebase/auth',()=>({getAuth:()=>({currentUser:null})}));
vi.mock('@masarat/firebase',()=>({getApp:()=>({})}));
vi.mock('@/lib/confirm-delivery',()=>({deliveryFetch:send,confirmDelivery:confirm}));
import {apiFetch,ApiError} from '@/lib/api-client';
it('preserves the typed VAT rejection so the form can refresh only a known unposted attempt',async()=>{
  send.mockResolvedValueOnce(Response.json({error:'VAT changed',code:'VAT_SETTINGS_CHANGED'},{status:409}));
  const error=await apiFetch('/api/invoices/create-direct',{method:'POST',body:'{}'}).catch(e=>e);
  expect(error).toBeInstanceOf(ApiError);expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({message:'VAT changed',status:409,code:'VAT_SETTINGS_CHANGED'});
  expect(confirm).not.toHaveBeenCalled();
});
it('keeps an ordinary conflict distinct from the refreshable VAT rejection',async()=>{
  send.mockResolvedValueOnce(Response.json({error:'Key already used'},{status:409}));
  const error=await apiFetch('/api/invoices/create-direct').catch(e=>e);
  expect(error).toMatchObject({message:'Key already used',status:409});expect(error).toMatchObject({code:undefined});
});
it('leaves an uncertain network failure unclassified',async()=>{
  const error=new TypeError('Failed to fetch');send.mockRejectedValueOnce(error);
  await expect(apiFetch('/api/invoices/create-direct')).rejects.toBe(error);
});
