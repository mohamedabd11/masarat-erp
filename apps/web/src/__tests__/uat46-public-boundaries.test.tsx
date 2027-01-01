// @vitest-environment happy-dom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi} from 'vitest';
import {AuthProvider} from '@/providers/AuthProvider';
import {reportReadMessage} from '@/lib/report-read-message';
const state=vi.hoisted(()=>({path:'/ar/terms',push:vi.fn()}));
vi.mock('next/navigation',()=>({usePathname:()=>state.path,useRouter:()=>({push:state.push})}));
vi.mock('@masarat/firebase',()=>({useAuth:()=>({user:null,loading:false})}));
vi.mock('@/lib/auth-sync-session',()=>({resetAuthSync:()=>{},syncAuthSession:vi.fn()}));
vi.mock('@/lib/api-client',()=>({apiFetch:()=>{throw Error('No requests on public read')}}));
for(const locale of ['ar','en'])it.each(['terms','privacy','support','terms/private','dashboard','settings'])('guards %s public information boundaries ('+locale+')',async path=>{
 vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);state.path='/'+locale+'/'+path;state.push.mockReset();
 const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);try{
 await act(async()=>root.render(<AuthProvider><p>PUBLIC-CONTENT</p></AuthProvider>));
 if(['terms','privacy','support'].includes(path)){expect(host.textContent).toContain('PUBLIC-CONTENT');expect(state.push).not.toHaveBeenCalled();}
 else{expect(host.textContent).toBe('');expect(state.push).toHaveBeenCalledWith('/'+locale+'/login');}
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
it.each([true,false])('localizes coded VAT and hides raw unexpected API details (%s)',ar=>{
 expect(reportReadMessage({code:'VAT_NOT_REGISTERED',status:422},ar)).toBe(ar?'الوكالة غير مسجلة في ضريبة القيمة المضافة':'This agency is not registered for VAT.');
 expect(reportReadMessage({message:'SQL STACK PRIVATE',status:500},ar)).not.toContain('SQL');
 expect(reportReadMessage({status:403},ar)).toBe(ar?'المستند غير متاح لهذا الحساب.':'This document is unavailable for this account.');
});
