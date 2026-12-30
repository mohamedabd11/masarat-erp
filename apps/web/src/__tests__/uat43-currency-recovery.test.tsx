// @vitest-environment happy-dom
import React,{act} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {CurrenciesClient} from '@/components/currencies/CurrenciesClient';
import {apiFetch} from '@/lib/api-client';
const state=vi.hoisted(()=>({user:{uid:'synthetic',agencyId:'A'},auth:{currentUser:{getIdToken:async()=> 'synthetic-token'}}}));
vi.mock('@masarat/firebase',()=>({useAuth:()=>({user:state.user}),getApp:()=>({})}));
vi.mock('firebase/auth',()=>({getAuth:()=>state.auth}));
let root:Root,host:HTMLDivElement;
const settle=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});
const response=(code:string)=>Response.json({rates:[{id:code,fromCurrency:code,toCurrency:'SAR',rate:37500,buyRate:37500,sellRate:37500,effectiveDate:'2026-01-01',source:'manual',isActive:true}]});
beforeEach(()=>{vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);state.user={uid:'synthetic',agencyId:'A'};host=document.body.appendChild(document.createElement('div'));root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.restoreAllMocks();vi.unstubAllGlobals();});
it.each(['ar','en'])('ignores a late %s agency response and never labels a previous agency rate as a new read',async locale=>{
 let finish!:(r:Response)=>void;const send=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{finish=resolve;})).mockResolvedValueOnce(response('EUR'));vi.stubGlobal('fetch',send);
 await act(async()=>root.render(<CurrenciesClient locale={locale}/>));await settle();
 state.user={uid:'synthetic-B',agencyId:'B'};await act(async()=>root.render(<CurrenciesClient locale={locale}/>));await settle();
 expect(host.textContent).toContain('EUR');await act(async()=>finish(response('USD')));await settle();expect(host.textContent).not.toContain('USD');expect(host.textContent).toContain('EUR');expect(send.mock.calls.every(([,options])=>!options.method||options.method==='GET')).toBe(true);
});
it.each(['ar','en'])('clears %s stored values on a failed new read, then recovers to a true empty result',async locale=>{
 const send=vi.fn().mockResolvedValueOnce(response('USD')).mockResolvedValueOnce(Response.json({error:'Synthetic failure'},{status:500})).mockResolvedValueOnce(Response.json({rates:[]}));vi.stubGlobal('fetch',send);vi.spyOn(console,'error').mockImplementation(()=>{});
 await act(async()=>root.render(<CurrenciesClient locale={locale}/>));await settle();expect(host.textContent).toContain('USD');
 state.user={uid:'synthetic-B',agencyId:'B'};await act(async()=>root.render(<CurrenciesClient locale={locale}/>));await settle();expect(host.textContent).not.toContain('USD');expect(host.textContent).toContain(locale==='ar'?'خطأ في تحميل أسعار الصرف':'Failed to load exchange rates');
 const retry=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()===(locale==='ar'?'إعادة المحاولة':'Retry'))!;await act(async()=>retry.click());await settle();
 expect(host.textContent).toContain(locale==='ar'?'لا توجد أسعار صرف مخزنة بعد.':'No exchange rates have been stored yet.');expect(host.textContent).not.toContain('USD');expect(host.textContent).not.toContain('Seeding');
 expect(send.mock.calls.every(([,options])=>!options.method||options.method==='GET')).toBe(true);
});
it.each(['ar','en'])('does not expose an API existence or tenant hint in %s read denials',async locale=>{
 document.documentElement.lang=locale;for(const status of [403,404]){vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({error:'PRIVATE-OTHER-AGENCY-EXISTS'},{status})));await expect(apiFetch('/api/supplier-payments/foreign')).rejects.toMatchObject({status,message:locale==='ar'?'المستند غير متاح لهذا الحساب.':'This document is unavailable for this account.'});}
});
