// @vitest-environment happy-dom
import React,{act} from 'react';
import{createRoot}from'react-dom/client';
import{it,expect,vi}from'vitest';
import{FinancialReportHeader}from'@/components/reports/FinancialReportHeader';
const state=vi.hoisted(()=>({reportAgencyNames:{nameAr:'',nameEn:''},reportSubject:'A' as string|null}));
vi.mock('@/providers/SubscriptionProvider',()=>({useSubscription:()=>state}));
it.each([true,false])('never renders a previous tenant heading while report identity is unavailable (%s)',async isAr=>{
 vi.stubGlobal('React',React);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);const host=document.body.appendChild(document.createElement('div')),root=createRoot(host);
 try{
 const view=()=>root.render(<FinancialReportHeader id="ap" isAr={isAr} period={{kind:'asOf',asOf:'2026-12-31'}}/>);
 state.reportAgencyNames={nameAr:'AGENCY-A-AR',nameEn:'AGENCY-A-EN'};state.reportSubject='A';await act(async()=>view());expect(host.textContent).toContain(isAr?'AGENCY-A-AR':'AGENCY-A-EN');expect(host.querySelectorAll('h2')).toHaveLength(1);
 state.reportSubject=null;await act(async()=>view());expect(host.textContent).toBe('');
 state.reportSubject='B';state.reportAgencyNames=isAr?{nameAr:' ',nameEn:'AGENCY-B'}:{nameAr:'AGENCY-B',nameEn:' '};await act(async()=>view());expect(host.textContent).not.toContain('AGENCY-A');expect(host.textContent).toContain('AGENCY-B');expect(host.textContent).toContain(isAr?'كما في تاريخ':'As of');expect(host.textContent).not.toContain('SAR');
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
