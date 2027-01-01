'use client';

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { CustomerOpeningFields, openingDocumentFromForm, validateOpeningForm } from './CustomerOpeningFields';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Card } from '@/components/ui/Card';
import { formatCurrency } from '@/lib/utils';

type Entry={id:string;entryNumber:string;date:string;reference:string|null;source:string;sourceId:string;debitHalalas:number;creditHalalas:number};
type Snapshot={customer:{openingBalanceHalalas:number;updatedAt:string};entries:Entry[]};
export function CustomerOpeningSection({customerId,isAr,onChanged}:{customerId:string;isAr:boolean;onChanged:()=>void}){
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 const [expanded,setExpanded]=useState(false),[formErrors,setFormErrors]=useState<Record<string,string>>({}),[ready,setReady]=useState(false);
 const requestKey=useRef<{intent:string;key:string}|null>(null);
 useEffect(()=>{
  let cancelled=false;setSnapshot(null);setError('');
  apiFetch<Snapshot>(`/api/customers/${customerId}/opening`).then(s=>{if(!cancelled)setSnapshot(s);}).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:'Unable to load opening document');});
  return()=>{cancelled=true;};
 },[customerId,reload]);
 const reversed=new Set(snapshot?.entries.filter(e=>e.source==='customer_opening_reversal').map(e=>e.sourceId));
 const active=snapshot?.entries.find(e=>e.source==='customer_opening'&&!reversed.has(e.id));
 const legacy=!!snapshot&&snapshot.customer.openingBalanceHalalas>0&&snapshot.entries.length===0;
 async function submit(event:React.FormEvent<HTMLFormElement>){
  event.preventDefault();if(!snapshot||busy)return;
  const fields=new FormData(event.currentTarget);
  const issues=validateOpeningForm(fields,{isAr,reverse:!!active,needsAmount:!active&&!legacy});setFormErrors(issues);if(Object.keys(issues).length)return;
  setBusy(true);setError('');
  try{
   const document=openingDocumentFromForm(fields);
   const amountHalalas=legacy?snapshot!.customer.openingBalanceHalalas:Math.round(Number(fields.get('amount'))*100);
   const payload={...document,action:active?'reverse':'post',amountHalalas,approveLegacyOpening:legacy,expectedUpdatedAt:snapshot!.customer.updatedAt};
   const intent=JSON.stringify(payload);
   if(requestKey.current?.intent!==intent)requestKey.current={intent,key:crypto.randomUUID()};
   await apiFetch(`/api/customers/${customerId}/opening`,{method:'POST',body:JSON.stringify({...payload,idempotencyKey:requestKey.current.key})});
   setReload(n=>n+1);setExpanded(false);setReady(false);onChanged();
  }catch(e){setError(e instanceof Error?e.message:'Unable to post opening document');}finally{setBusy(false);}
 }
 return <Card padding="sm" className="print:hidden">
  <div className="flex flex-wrap items-center justify-between gap-2">
    <div><h3 className="text-sm font-semibold">{isAr?'مستندات الرصيد الافتتاحي':'Opening balance documents'}</h3>
      {snapshot&&<p className="text-sm text-content-secondary">{isAr?'الرصيد الافتتاحي الحالي: ':'Current opening balance: '}{formatCurrency(snapshot.customer.openingBalanceHalalas,isAr?'ar-SA':'en-SA')}</p>}
    </div>
    <Button type="button" size="sm" variant="outline" disabled={busy||!snapshot} aria-expanded={expanded} onClick={()=>{setExpanded(value=>!value);setFormErrors({});setReady(false);}}>{expanded?(isAr?'إغلاق إجراء الافتتاحية':'Close opening action'):(isAr?'إدارة مستند الرصيد الافتتاحي':'Manage opening document')}</Button>
  </div>
  {error&&<p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  {!snapshot&&!error&&<p role="status">{isAr?'جارٍ التحميل…':'Loading…'}</p>}
  {(expanded||error)&&<Button type="button" size="sm" variant="outline" disabled={busy} onClick={()=>setReload(n=>n+1)}>{isAr?'تحديث مستندات الافتتاحي':'Reload opening documents'}</Button>}
  {snapshot&&<>
   {expanded&&snapshot.entries.map(e=><p key={e.id} className="my-2 text-xs">{e.date} · {e.entryNumber} · {e.reference} · {e.source==='customer_opening_reversal'?(isAr?'عكس':'Reversal'):(isAr?'افتتاحي':'Opening')} · {formatCurrency(e.debitHalalas||e.creditHalalas,isAr?'ar-SA':'en-SA')}</p>)}
   {legacy&&<p className="my-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{isAr?'هذا رصيد سابق غير مرحّل بهذا المسار. لن يُصحح تلقائيًا. راجع الأستاذ أولًا؛ اعتماد المستند أدناه يرحّل المبلغ نفسه، وقد يكرر الأثر إذا سبق قيده يدويًا.':'This legacy balance has no posting in this workflow. It is never repaired automatically. Review the ledger first: approval posts the same amount and could duplicate an earlier manual journal.'}</p>}

   {expanded && <form noValidate onChange={event=>{const issues=validateOpeningForm(new FormData(event.currentTarget),{isAr,reverse:!!active,needsAmount:!active&&!legacy});setFormErrors(issues);setReady(!Object.keys(issues).length);}} key={`${snapshot.customer.updatedAt}-${!!active}`} onSubmit={submit} className="mt-4 space-y-3">
    {!active&&!legacy&&<Input error={formErrors.amount} name="amount" label={isAr?'الرصيد المراد ترحيله (ر.س)':'Opening amount to post (SAR)'} type="number" min="0.01" step="0.01" required />}
    <CustomerOpeningFields isAr={isAr} reverse={!!active} errors={formErrors}/>
    <Button type="submit" disabled={busy||!ready}>{active?(isAr?'اعتماد قيد عكس الافتتاحي':'Approve opening reversal'):(isAr?'اعتماد وترحيل الرصيد الافتتاحي':'Approve and post opening balance')}</Button>
   </form>}
  </>}
 </Card>;
}
