// @vitest-environment happy-dom
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {it,expect,vi} from 'vitest';
import Page from '@/app/[locale]/(dashboard)/invoices/[id]/print/page';
const state=vi.hoisted(()=>({user:{uid:'A',agencyId:'A',claims:{role:'owner'}},read:vi.fn()}));
vi.mock('@masarat/firebase',()=>({useAuth:()=>({user:state.user})}));
vi.mock('@/lib/api-client',()=>({apiFetch:(...args:unknown[])=>state.read(...args)}));
vi.mock('next/link',()=>({default:({children,...props}:React.AnchorHTMLAttributes<HTMLAnchorElement>)=><a {...props}>{children}</a>}));
vi.mock('@/components/invoices/PrintableInvoice',()=>({PrintableInvoice:({invoice}:{invoice:{invoiceNumber:string}})=><div>{invoice.invoiceNumber}</div>}));
it.each(['ar','en'])('hides a previously loaded invoice immediately on an identity change and provides safe navigation (%s)',async locale=>{
 vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);state.user={uid:'A',agencyId:'A',claims:{role:'owner'}};
 const inv={id:'private',invoiceNumber:'A-PRIVATE-INVOICE',totalHalalas:1150,vatHalalas:150,subtotalHalalas:1000,paidHalalas:0,issueDate:'2026-12-31',type:'388',status:'issued'};
 state.read.mockImplementation(async(path:string)=>path.startsWith('/api/settings')?{agency:{nameAr:'A',isVatRegistered:false}}:{invoice:inv});
 const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);
 try{
 await act(async()=>{root.render(<Page params={{id:'private',locale}}/>);await new Promise(r=>setTimeout(r,10))});expect(host.textContent).toContain('A-PRIVATE-INVOICE');
 let deny!:(error:Error)=>void;state.read.mockImplementation((path:string)=>path.startsWith('/api/settings')?Promise.resolve({agency:{nameAr:'B'}}):new Promise((_,reject)=>{deny=reject}));state.user={uid:'B',agencyId:'B',claims:{role:'owner'}};
 await act(async()=>root.render(<Page params={{id:'private',locale}}/>));expect(host.textContent).not.toContain('A-PRIVATE-INVOICE');
 await act(async()=>deny(new Error(locale==='ar'?'المستند غير متاح لهذا الحساب.':'This document is unavailable for this account.')));expect(host.textContent).not.toContain('A-PRIVATE-INVOICE');expect(host.querySelector('a')?.getAttribute('href')).toBe('/'+locale+'/invoices');expect(host.textContent).toContain(locale==='ar'?'العودة إلى الفواتير':'Back to invoices');
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();state.read.mockReset();}
});
