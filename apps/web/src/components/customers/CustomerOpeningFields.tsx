'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { isStrictIsoDate } from '@/lib/report-dates';
import { Input } from '@/components/ui/Input';

type Account = { id:string; code:string; nameAr:string; nameEn:string|null; type:string; isActive:boolean; allowDirectEntry:boolean };
/** A deliberate document date and counteraccount: never silently choose an equity account. */
export function CustomerOpeningFields({ isAr, reverse=false, errors = {} }: { isAr:boolean; reverse?:boolean; errors?: Record<string, string> }) {
  const [accounts,setAccounts]=useState<Account[]>([]), [error,setError]=useState('');
  useEffect(()=>{
    if(reverse)return;
    let cancelled=false;
    apiFetch<{accounts:Account[]}>('/api/accounting/coa').then(r=>{
      if(!cancelled)setAccounts(r.accounts.filter(a=>a.type==='equity'&&a.isActive&&a.allowDirectEntry));
    }).catch(e=>{if(!cancelled)setError(e instanceof Error?e.message:'Unable to load accounts');});
    return ()=>{cancelled=true;};
  },[reverse]);
  return <div className="space-y-3">
    <p className="text-xs text-amber-800">{isAr
      ? (reverse?'سيُنشأ قيد عكسي مستقل بالحسابات الأصلية، مع الاحتفاظ بالمستند السابق.':'سيُرحّل مدين إلى ذمم العملاء 1120 ودائن إلى حساب حقوق الملكية الذي تختاره. راجع عدم سبق ترحيل المبلغ في الأستاذ.')
      : (reverse?'A separate reversal preserves the original document and its accounts.':'Posts a debit to receivables 1120 and a credit to your chosen equity account. Check that this amount has not already been posted to the ledger.')}</p>
    <Input error={errors.openingDate} name="openingDate" type="date" required label={isAr?'تاريخ مستند الافتتاحي / العكس':'Opening / reversal document date'} />
    <Input error={errors.openingReference} name="openingReference" required maxLength={200} label={isAr?'مرجع اعتماد الرصيد':'Opening approval reference'} />
    {!reverse&&<label className="block text-sm font-medium text-slate-700">{isAr?'الحساب المقابل المعتمد (حقوق ملكية)':'Approved counteraccount (equity)'}
      <select name="openingOffsetAccountId" aria-invalid={!!errors.openingOffsetAccountId} required defaultValue="" className="mt-1 block w-full rounded-lg border border-slate-200 p-2.5 text-sm">
        <option value="">{isAr?'اختر الحساب بعد المراجعة':'Select after review'}</option>
        {accounts.map(a=><option key={a.id} value={a.id}>{a.code} — {isAr?a.nameAr:(a.nameEn||a.nameAr)}</option>)}
      </select>
    </label>}
    {errors.openingOffsetAccountId && <p role="alert" className="text-xs text-red-700">{errors.openingOffsetAccountId}</p>}
    {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
    {errors.openingApproved && <p role="alert" className="text-xs text-red-700">{errors.openingApproved}</p>}
    <label className="flex items-start gap-2 text-sm"><input name="openingApproved" type="checkbox" required />{isAr?'راجعت المبلغ والتاريخ والمرجع والحسابات وأعتمد هذا المستند':'I reviewed and approve the amount, date, reference and accounts'}</label>
  </div>;
}

export function openingDocumentFromForm(fields:FormData) {
  if(fields.get('openingApproved')!=='on')throw new Error('يلزم اعتماد مستند الرصيد الافتتاحي / Approve the opening document');
  return {date:String(fields.get('openingDate')??''),reference:String(fields.get('openingReference')??''),offsetAccountId:String(fields.get('openingOffsetAccountId')??'')};
}

export function validateOpeningForm(fields: FormData, options: { isAr: boolean; reverse: boolean; needsAmount: boolean }) {
 const errors: Record<string, string> = {}, ar = options.isAr;
 if (options.needsAmount && (!Number.isFinite(Number(fields.get('amount'))) || Number(fields.get('amount')) <= 0)) errors.amount = ar ? 'أدخل مبلغًا موجبًا صحيحًا.' : 'Enter a valid positive amount.';
 if (!isStrictIsoDate(String(fields.get('openingDate') || ''))) errors.openingDate = ar ? 'اختر تاريخًا صحيحًا للمستند.' : 'Choose a valid document date.';
 if (!String(fields.get('openingReference') || '').trim()) errors.openingReference = ar ? 'أدخل مرجع اعتماد الرصيد.' : 'Enter an approval reference.';
 if (!options.reverse && !fields.get('openingOffsetAccountId')) errors.openingOffsetAccountId = ar ? 'اختر الحساب المقابل بعد المراجعة.' : 'Choose the reviewed counteraccount.';
 if (fields.get('openingApproved') !== 'on') errors.openingApproved = ar ? 'يلزم إقرار المراجعة والاعتماد قبل الترحيل.' : 'Review and approve the document before posting.';
 return errors;
}
