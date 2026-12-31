'use client';
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { FINANCIAL_CLASSIFICATIONS, FINANCIAL_NOTES, EQUITY_MOVEMENTS, suggestedSmeEdition, financialReviewSchema, historicalBasisSchema, type HistoricalBasis, type FinancialReview, type FinancialReviewSnapshot } from '@/lib/financial-review-model';
import { FinancialTransitionFields, HistoricalBasisFields } from './FinancialReviewEvidence';
import type { FinancialStatementDraft } from '@/lib/financial-statement-draft';
import type { ReportPeriod } from '@/lib/reports-dashboard-model';

export function FinancialReviewPanel({snapshot,period,catalogue,entries,isAr,canArchive,onSaved,onDirty}:{snapshot:FinancialReviewSnapshot;period:ReportPeriod;catalogue:NonNullable<FinancialStatementDraft['reviewCatalogue']>;entries:NonNullable<FinancialStatementDraft['equityReviewEntries']>['current'];isAr:boolean;canArchive:boolean;onSaved:()=>void;onDirty:(dirty:boolean)=>void}){
 const [review,setReview]=useState<FinancialReview>(()=>structuredClone(snapshot.review)),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[history,setHistory]=useState<{userId:string;createdAt:string;metadata:{reason?:string;historicalAction?:string};after?:{historical?:{revision:number}}}[]|null>(null);
 const [recordHistory,setRecordHistory]=useState(false);
 const [basis,setBasis]=useState<HistoricalBasis>(()=>snapshot.historical?.basis??{method:'posted_only',ledgerReference:'',classificationReference:'',approvalReference:''});
 const dirty=recordHistory||reason.trim()!==''||JSON.stringify(review)!==JSON.stringify(snapshot.review);
 useEffect(()=>{onDirty(dirty)},[dirty,onDirty]);
 useEffect(()=>()=>onDirty(false),[onDirty]);
 const alive=useRef(true);useEffect(()=>{alive.current=true;return()=>{alive.current=false}},[]);const t=(a:string,e:string)=>isAr?a:e;
 const f=review.framework,field='rounded border border-surface-border bg-surface-card px-2 py-1 text-sm text-content-primary';
 const classLabels:Record<string,string>={current_asset:t('أصل متداول','Current asset'),non_current_asset:t('أصل غير متداول','Non-current asset'),current_liability:t('التزام متداول','Current liability'),non_current_liability:t('التزام غير متداول','Non-current liability'),operating_revenue:t('إيراد تشغيلي','Operating revenue'),other_revenue:t('إيراد آخر','Other revenue'),cost_of_sales:t('تكلفة خدمات','Service costs'),operating_expense:t('مصروف تشغيلي','Operating expense'),other_expense:t('مصروف آخر','Other expense'),equity:t('حقوق ملكية','Equity')};
 const movementLabels:Record<string,string>={owner_contribution:t('مساهمة مالك','Owner contribution'),distribution:t('توزيعات / مسحوبات','Distributions / drawings'),reserve_transfer:t('تحويل احتياطي','Reserve transfer'),other_equity:t('حركة ملكية أخرى','Other equity movement'),oci:t('دخل شامل آخر مثبت','Documented OCI')};
 function setClass(code:string,value:string){const classes={...review.classes};if(value)classes[code]=value as FinancialReview['classes'][string];else delete classes[code];setReview({...review,classes})}
 const uniqueEntries=[...new Map(entries.map(e=>[e.id,e])).values()];
 const readyToSave=dirty&&reason.trim().length>=3&&financialReviewSchema.safeParse(review).success
  &&(!snapshot.historical||recordHistory)&&(!recordHistory||canArchive&&historicalBasisSchema.safeParse(basis).success);
 function discard(){setReview(structuredClone(snapshot.review));setReason('');setRecordHistory(false);
  setBasis(snapshot.historical?.basis??{method:'posted_only',ledgerReference:'',classificationReference:'',approvalReference:''});setError('')}
 async function save(){
  if(busy||!readyToSave)return;setBusy(true);setError('');
  try{await apiFetch('/api/reports/financial-statements/review',{method:'PATCH',body:JSON.stringify({period,expectedRevision:snapshot.revision,reason,review,
    ...(recordHistory?{historical:{action:snapshot.historical?'restate':'record',basis}}:{})})});if(alive.current)onSaved()}
  catch{if(alive.current)setError(t('تعذّر الحفظ. راجع الأدلة المطلوبة، أو أعد تحميل المراجعة إذا عدّلها مستخدم آخر.','Could not save. Check the required evidence, or reload if another reviewer changed this revision.'))}
  finally{if(alive.current)setBusy(false)}
 }
 async function exportRevision(revision:number){
  try{
   const result=await apiFetch('/api/reports/financial-statements/review?'+new URLSearchParams({...period,revision:String(revision)}));
   if(!alive.current)return;
   const link=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));
   link.href=url;link.download=`financial-review-${period.from}-${period.to}-r${revision}.json`;link.click();
   window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch{if(alive.current)setError(t('تعذّر تنزيل النسخة التاريخية.','Could not download the historical snapshot.'))}
 }
 async function loadHistory(){setError('');try{const result=await apiFetch<{history:NonNullable<typeof history>}>('/api/reports/financial-statements/review?'+new URLSearchParams({from:period.from,to:period.to}));if(alive.current)setHistory(result.history)}catch{if(alive.current)setError(t('تعذّر تحميل سجل المراجعة.','Could not load review history.'))}}
 return <details data-financial-review={`${period.from}/${period.to}`} data-document-controls className="rounded-xl border border-surface-border p-4 print:hidden">
  <summary className="cursor-pointer font-semibold">{t('مراجعة التصنيفات والسياسات والإيضاحات','Review classifications, policies and disclosures')} · {period.from} — {period.to}</summary>
  <fieldset disabled={busy} className="mt-4 min-w-0 space-y-5">
   <p className="text-sm">{t('مراجعة عرض خاصة بهذه الوكالة وهذه الفترة فقط. لا تغيّر الدليل أو القيود أو الأرصدة. المقترحات تحتاج مراجعة طبيعة الحساب والاستحقاق، خاصة تجزئة نهاية الخدمة وأموال العملاء. الحفظ يسجل المراجع والسبب والإصدار ولا يعتمد القوائم نهائيًا.','Presentation review for this agency and exact period only. It does not change the chart, journals or balances. Suggestions require review of nature and maturity, especially employee-benefit splits and customer funds. Saving records reviewer, reason and revision; it does not issue final statements.')}</p>
   <p className="text-xs">{t('إصدار المراجعة','Review revision')}: {snapshot.revision} · {snapshot.updatedBy??t('لم تُحفظ مراجعة','No saved review')}</p>
   <button type="button" className={field} disabled={busy} onClick={()=>setReview({...review,classes:{...Object.fromEntries(catalogue.filter(a=>a.suggested).map(a=>[a.code,a.suggested])),...review.classes} as FinancialReview['classes']})}>{t('املأ المقترحات للمراجعة دون حفظ','Fill suggestions for review without saving')}</button>
   <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr><th>{t('الحساب','Account')}</th><th>{t('المسجل في الدليل','Chart classification')}</th><th>{t('تصنيف عرض الفترة','Period presentation class')}</th></tr></thead><tbody>{catalogue.map(a=><tr key={a.code}><th className="p-2 text-start font-normal">{a.code} · {isAr?a.nameAr:a.nameEn||a.nameAr}</th><td>{a.subType||'—'}</td><td><select className={field} aria-label={`${t('تصنيف','Class')} ${a.code}`} disabled={busy} value={review.classes[a.code]??''} onChange={e=>setClass(a.code,e.target.value)}><option value="">{t('غير مصنف للفترة','Unclassified for this period')}</option>{(FINANCIAL_CLASSIFICATIONS[a.type as keyof typeof FINANCIAL_CLASSIFICATIONS]??[]).map(k=><option key={k} value={k}>{classLabels[k]}</option>)}</select></td></tr>)}</tbody></table></div>
   <fieldset className="space-y-3"><legend className="font-semibold">{t('الإطار المنطبق على الفترة','Framework for this period')}</legend>
    <p className="text-sm">{t('اقتراح حسب بداية الفترة، لا إثبات اعتماد محلي أو أهلية','Suggestion by period start, not proof of eligibility or local endorsement')}: IFRS for SMEs {suggestedSmeEdition(period.from)}. {t('نسخة 2025 تسري للفترات السنوية التي تبدأ من 2027-01-01؛ التطبيق المبكر يحتاج قرارًا ومراجع اعتماد سعودي.','The 2025 edition is effective for annual periods beginning 2027-01-01; early adoption requires a decision and Saudi endorsement evidence.')}</p>
    <label className="grid gap-1">{t('نسخة المعيار','Edition')}<select className={field} value={f.edition} onChange={e=>setReview({...review,framework:{...f,edition:e.target.value as typeof f.edition}})}>{['unconfirmed','2015','2025'].map(v=><option key={v} value={v}>{v==='unconfirmed'?t('غير محسومة','Unconfirmed'):v}</option>)}</select></label>
    <label className="grid gap-1">{t('أهلية المنشأة للمعيار','Entity eligibility')}<select className={field} value={f.eligible} onChange={e=>setReview({...review,framework:{...f,eligible:e.target.value as typeof f.eligible}})}>{['unconfirmed','yes','no'].map(v=><option key={v} value={v}>{v==='unconfirmed'?t('غير محسومة','Unconfirmed'):v==='yes'?t('مؤهلة وفق المراجعة','Eligible per review'):t('غير مؤهلة','Not eligible')}</option>)}</select></label>
    <label className="flex gap-2"><input type="checkbox" checked={f.earlyAdoption} onChange={e=>setReview({...review,framework:{...f,earlyAdoption:e.target.checked}})}/>{t('قرار تطبيق مبكر موثق','Documented early-adoption decision')}</label>
    <label className="grid gap-1">{t('مرجع اعتماد الإصدار وأهليته محليًا','Local endorsement and eligibility reference')}<textarea maxLength={4000} className={field} value={f.endorsementReference} onChange={e=>setReview({...review,framework:{...f,endorsementReference:e.target.value}})}/></label>
   </fieldset>
   <fieldset className="space-y-3"><legend className="font-semibold">{t('الدخل الشامل الآخر وحركات الملكية','OCI and equity transactions')}</legend>
    <label className="grid gap-1">{t('انطباق الدخل الشامل الآخر','OCI applicability')}<select className={field} value={review.oci} onChange={e=>setReview({...review,oci:e.target.value as FinancialReview['oci']})}>{['unassessed','not_applicable','applicable'].map(v=><option key={v} value={v}>{v==='unassessed'?t('لم يُقيّم','Unassessed'):v==='applicable'?t('منطبق بمستندات','Applicable with evidence'):t('غير منطبق بمراجعة','Not applicable per review')}</option>)}</select></label>
    <label className="grid gap-1">{t('مرجع تقييم الانطباق','Applicability evidence')}<textarea className={field} maxLength={4000} value={review.ociReference} onChange={e=>setReview({...review,ociReference:e.target.value})}/></label>
    {uniqueEntries.map(e=><div key={e.id} className="grid gap-2 rounded border border-surface-border p-3"><span>{e.date} · {e.number} · {e.description}</span><label>{t('نوع حركة الملكية','Equity movement type')}<select className={field} value={review.equityEntries[e.id]?.kind??''} onChange={event=>{const next={...review.equityEntries},kind=event.target.value;if(!kind)delete next[e.id];else next[e.id]={kind:kind as typeof EQUITY_MOVEMENTS[number],reference:next[e.id]?.reference??''};setReview({...review,equityEntries:next})}}><option value="">{t('تحتاج تصنيفًا','Pending classification')}</option>{EQUITY_MOVEMENTS.map(k=><option key={k} value={k}>{movementLabels[k]}</option>)}</select></label>{review.equityEntries[e.id]&&<label>{t('مرجع المستند','Supporting record')}<input className={field} maxLength={4000} value={review.equityEntries[e.id]!.reference} onChange={event=>setReview({...review,equityEntries:{...review.equityEntries,[e.id]:{...review.equityEntries[e.id]!,reference:event.target.value}}})}/></label>}</div>)}
   </fieldset>
   <fieldset className="space-y-4"><legend className="font-semibold">{t('الإيضاحات المرقمة — نص المنشأة ومراجعه','Numbered disclosures — entity text and evidence')}</legend>{FINANCIAL_NOTES.map(n=>{const v=review.notes[n.id];const update=(next:Partial<typeof v>)=>setReview({...review,notes:{...review.notes,[n.id]:{...v,...next}}});return <details className="rounded border border-surface-border p-3" key={n.id}><summary>{n.id} · {isAr?n.ar:n.en}</summary><div className="mt-2 grid gap-2"><label>{t('حالة الإيضاح','Disclosure status')}<select className={field} value={v.status} onChange={e=>update({status:e.target.value as typeof v.status})}><option value="draft">{t('مسودة تحتاج مراجعة','Draft requiring review')}</option><option value="reviewed">{t('مراجع بمستند','Reviewed with evidence')}</option><option value="not_applicable">{t('غير منطبق مع بيان السبب','Not applicable with reason')}</option></select></label><label className="grid">{t('النص العربي','Arabic text')}<textarea className={field} dir="rtl" maxLength={4000} value={v.ar} onChange={e=>update({ar:e.target.value})}/></label><label className="grid">{t('النص الإنجليزي','English text')}<textarea className={field} dir="ltr" maxLength={4000} value={v.en} onChange={e=>update({en:e.target.value})}/></label><label className="grid">{t('مرجع المستند أو قرار عدم الانطباق','Evidence or non-applicability reference')}<textarea className={field} maxLength={4000} value={v.reference} onChange={e=>update({reference:e.target.value})}/></label></div></details>})}</fieldset>
   <FinancialTransitionFields t={t} value={review.transition} onChange={transition=>setReview({...review,transition})}/>
   {(canArchive||snapshot.historical)&&<fieldset className="min-w-0 space-y-3">
    <legend className="font-semibold">{t('نسخة الفترة التاريخية','Historical period snapshot')}</legend>
    {snapshot.historical&&<p className="text-sm break-words">{t('النسخة المحفوظة','Saved snapshot')} {snapshot.historical.revision} · {snapshot.historical.basis.approvalReference}</p>}
    {canArchive&&<label className="flex gap-2"><input type="checkbox" checked={recordHistory} onChange={e=>setRecordHistory(e.target.checked)}/>
     {snapshot.historical?t('إعادة عرض موثقة مع حفظ النسخة السابقة','Record an evidenced restatement and retain the prior snapshot'):t('توثيق نسخة تاريخية من هذه الفترة','Record an evidenced historical snapshot')}</label>}
    {recordHistory&&<HistoricalBasisFields t={t} basis={basis} onChange={setBasis}/>}
   </fieldset>}
   <label className="grid gap-1">{t('سبب حفظ المراجعة','Reason for saving review')}<textarea className={field} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} disabled={busy}/></label>
   <div className="flex flex-wrap gap-3"><button type="button" disabled={busy||!readyToSave} className={field} onClick={()=>void save()}>{t('حفظ مراجعة العرض','Save presentation review')}</button><button type="button" className={field} disabled={busy||!dirty} onClick={discard}>{t('إلغاء التعديلات','Discard edits')}</button><button type="button" className={field} disabled={busy} onClick={()=>void loadHistory()}>{t('سجل المراجعة','Review history')}</button></div>
   {!readyToSave&&<p className="text-sm">{dirty?t('أدخل سبب الحفظ واستكمل المراجع المطلوبة. تغيير نسخة تاريخية يتطلب إعادة عرض موثقة.','Enter a reason and the required evidence. Changes to a historical snapshot require an evidenced restatement.'):t('يُتاح الحفظ بعد تعديل المراجعة وإدخال السبب.','Saving is available after editing the review and entering a reason.')}</p>}
   {error&&<p role="alert">{error}</p>}{history&&<ul className="space-y-2 break-words text-sm">{history.map((h,i)=><li key={i}>{h.createdAt} · {h.userId} · {h.metadata?.reason}
    {h.after?.historical&&<button type="button" className="ms-2 underline" onClick={()=>void exportRevision(h.after!.historical!.revision)}>{t('تنزيل النسخة التاريخية','Download historical snapshot')} {h.after.historical.revision}</button>}
   </li>)}</ul>}
  </fieldset>
 </details>;
}
