// @vitest-environment happy-dom
import React,{act} from 'react';
import{createRoot}from'react-dom/client';
import{it,expect,vi}from'vitest';
import Help from '@/app/[locale]/(dashboard)/help/page';
import {MASARAT_SUPPORT_POLICY,supportPageHref}from'@/lib/support-policy';
const state=vi.hoisted(()=>({locale:'en',user:{uid:'A',agencyId:'A'},read:vi.fn()}));
vi.mock('next-intl',()=>({useLocale:()=>state.locale}));
vi.mock('@masarat/firebase',()=>({useAuth:()=>({user:state.user})}));
vi.mock('@/lib/api-client',()=>({apiFetch:(...args:unknown[])=>state.read(...args)}));
vi.mock('next/link',()=>({default:({children,prefetch,...props}:React.AnchorHTMLAttributes<HTMLAnchorElement>&{prefetch?:boolean})=><a {...props}>{children}</a>}));
it.each(['ar','en'])('retains scoped agency contact and hides unapproved platform channels (%s)',async locale=>{
 vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);state.locale=locale;state.user={uid:'A',agencyId:'A'};state.read.mockResolvedValue({agency:{nameAr:'A agency',contactEmail:'agency-a@example.invalid',contactPhone:'+966500000001',contactHours:'Agency hours'}});
 const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);
 try{await act(async()=>{root.render(<Help/>);await new Promise(r=>setTimeout(r,5))});expect(host.textContent).toContain('agency-a@example.invalid');expect(host.querySelector('a[href="tel:+966500000001"]')).not.toBeNull();expect(host.querySelector('[data-platform-support]')?.textContent).toContain(MASARAT_SUPPORT_POLICY.notice[locale as 'ar'|'en']);expect(host.querySelector('a[href*="wa.me"]')).toBeNull();expect(host.textContent).not.toContain('09:00');
 let resolve!:(v:unknown)=>void;state.read.mockImplementation(()=>new Promise(r=>{resolve=r}));state.user={uid:'B',agencyId:'B'};await act(async()=>root.render(<Help/>));expect(host.textContent).not.toContain('agency-a@example.invalid');
 await act(async()=>resolve({agency:{nameAr:'B agency',contactEmail:'agency-b@example.invalid'}}));expect(host.textContent).toContain('agency-b@example.invalid');expect(host.textContent).not.toContain('agency-a@example.invalid');expect(host.querySelector('[data-platform-support] a')?.getAttribute('href')).toBe(supportPageHref(locale));
 }finally{await act(async()=>root.unmount());host.remove();state.read.mockReset();vi.unstubAllGlobals();}
});
