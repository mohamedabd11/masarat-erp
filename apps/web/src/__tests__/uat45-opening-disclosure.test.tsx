// @vitest-environment happy-dom
import React,{act} from 'react';
import{createRoot}from'react-dom/client';
import{it,expect,vi}from'vitest';
import{CustomerOpeningSection}from'@/components/customers/CustomerOpeningSection';
const state=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('@/lib/api-client',()=>({apiFetch:(...args:unknown[])=>state.read(...args)}));
async function mount(isAr:boolean){vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);await act(async()=>{root.render(<CustomerOpeningSection customerId="fixture" isAr={isAr} onChanged={()=>{throw Error('No posting allowed in display tests')}}/>);await new Promise(r=>setTimeout(r,5))});return{host,root};}
function button(host:HTMLElement,text:string){return [...host.querySelectorAll('button')].find(node=>node.textContent?.trim()===text)!;}
it.each([true,false])('keeps a legacy-opening warning visible with the posting form collapsed (%s)',async isAr=>{
 state.read.mockResolvedValue({customer:{openingBalanceHalalas:2222,updatedAt:'v'},entries:[]});const{host,root}=await mount(isAr);
 try{expect(host.textContent).toContain('22.22');expect(host.textContent).toContain(isAr?'لن يُصحح تلقائيًا':'never repaired automatically');expect(host.querySelector('form')).toBeNull();await act(async()=>button(host,isAr?'إدارة مستند الرصيد الافتتاحي':'Manage opening document').click());expect(host.querySelector('form')).not.toBeNull();expect(button(host,isAr?'اعتماد وترحيل الرصيد الافتتاحي':'Approve and post opening balance').disabled).toBe(true);expect(state.read.mock.calls.every(call=>!call[1]?.method||call[1].method==='GET')).toBe(true);
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();state.read.mockReset();}
});
it.each([true,false])('keeps failed reads visible and recoverable without exposing the form or posting (%s)',async isAr=>{
 state.read.mockRejectedValueOnce(Error('READ-FAILED')).mockResolvedValue({customer:{openingBalanceHalalas:0,updatedAt:'v'},entries:[]});const{host,root}=await mount(isAr);
 try{expect(host.querySelector('[role=alert]')?.textContent).toContain('READ-FAILED');expect(host.querySelector('form')).toBeNull();await act(async()=>{button(host,isAr?'تحديث مستندات الافتتاحي':'Reload opening documents').click();await new Promise(r=>setTimeout(r,5))});expect(host.querySelector('[role=alert]')).toBeNull();expect(host.textContent).toContain('0.00');expect(state.read.mock.calls.every(call=>!call[1]?.method||call[1].method==='GET')).toBe(true);
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();state.read.mockReset();}
});
