'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { apiFetch } from '@/lib/api-client';
import type { ZatcaDeveloperKind, ZatcaDeveloperResult } from '@/lib/schema/zatca';

export interface DeveloperDocument {
  id: string;
  number: string;
  kind: ZatcaDeveloperKind;
  result: ZatcaDeveloperResult | null;
  createdAt: string;
  vatNumber: string;
}

const path = '/api/agencies/zatca/developer-documents';

export function developerTitle(isAr: boolean) {
  return isAr ? 'بيئة مطورين — ليست فاتورة ضريبية حقيقية' : 'Developer environment — not a real tax invoice';
}

export function developerDocumentName(kind: ZatcaDeveloperKind, isAr: boolean) {
  return ({
    b2c: isAr ? 'فاتورة مبسطة B2C' : 'Simplified B2C invoice',
    b2b: isAr ? 'فاتورة قياسية B2B' : 'Standard B2B invoice',
    credit_note: isAr ? 'إشعار دائن' : 'Credit note',
  })[kind];
}

export function DeveloperDocumentStatus({ result, isAr }: { result: DeveloperDocument['result']; isAr: boolean }) {
  const label = !result ? (isAr ? 'قيد الإرسال' : 'Pending') : ({
    submitted: isAr ? 'مقبول لدى بيئة المطورين' : 'Accepted by the developer sandbox',
    warning: isAr ? 'مقبول مع تحذيرات' : 'Accepted with warnings',
    rejected: isAr ? 'مرفوض' : 'Rejected',
    error: isAr ? 'الإرسال غير ناجح' : 'Submission unsuccessful',
  })[result.status];
  return <div className="space-y-2">
    <p className="font-semibold">{label} {result?.upstreamStatus && <bdi className="font-mono text-sm">{result.upstreamStatus}</bdi>}</p>
    {!!result?.messages.length && <ul className="list-disc space-y-1 ps-5">
      {result.messages.map((message, index) => <li key={index} dir="auto">
        {message.code && <bdi className="font-mono font-semibold">{message.code} </bdi>}{message.message}
      </li>)}
    </ul>}
  </div>;
}

export function DeveloperDocuments({ locale }: { locale: string }) {
  const isAr = locale === 'ar';
  const [status, setStatus] = useState<string>();
  const [documents, setDocuments] = useState<DeveloperDocument[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const [profile, data] = await Promise.all([
      apiFetch<{ status: string; errorMessage: string | null }>('/api/agencies/zatca/status?environment=developer', { cache: 'no-store' }),
      apiFetch<{ documents: DeveloperDocument[] }>(path, { cache: 'no-store' }),
    ]);
    setStatus(profile.status);
    setDocuments(data.documents);
    return profile;
  }

  useEffect(() => {
    void load().then(profile => setError(profile.errorMessage ?? '')).catch(error => setError(error.message));
  }, []);

  async function onboard() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const completing = status === 'compliance';
      await apiFetch('/api/agencies/zatca/' + (completing ? 'complete-onboarding' : 'onboard'), {
        method: 'POST', body: JSON.stringify({ environment: 'developer' }),
      });
      setNotice(completing
        ? (isAr ? 'اكتمل تأهيل بيئة المطورين' : 'Developer onboarding complete')
        : (isAr ? 'صدرت شهادة الامتثال التجريبية' : 'Test compliance certificate issued'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      await load().catch(() => {});
      setBusy(false);
    }
  }

  async function submit(kind: ZatcaDeveloperKind, invalidAddress = false) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const { document } = await apiFetch<{ document: DeveloperDocument }>(path, {
        method: 'POST', body: JSON.stringify({ kind, invalidAddress }),
      });
      setDocuments(current => [document, ...current]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }

  return <Card className="space-y-4">
    <h2 className="font-semibold">{isAr ? 'مطورين ZATCA — بيانات وهمية' : 'ZATCA Developer Sandbox — synthetic data'}</h2>
    <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900">{developerTitle(isAr)}</p>
    {!status && !error && <p role="status">{isAr ? 'جارٍ تحميل حالة التأهيل…' : 'Loading onboarding status…'}</p>}
    {status && status !== 'production' && <Button type="button" onClick={() => void onboard()} loading={busy}>
      {status === 'compliance'
        ? (isAr ? 'فحص الامتثال وطلب الشهادة النهائية' : 'Check compliance and request final test certificate')
        : (isAr ? 'طلب شهادة امتثال ببيانات الاختبار' : 'Request compliance certificate with test data')}
    </Button>}
    {!status && error && <Button variant="outline" type="button" onClick={() => void load().then(profile => setError(profile.errorMessage ?? '')).catch(err => setError(err.message))}>
      {isAr ? 'إعادة تحميل الحالة' : 'Reload status'}
    </Button>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status" className="text-emerald-700">{notice}</p>}
    {status === 'production' && <>
      <p className="text-sm font-medium text-emerald-700">{isAr ? 'بيئة المطورين جاهزة لإرسال مستندات الاختبار' : 'Developer sandbox ready to submit test documents'}</p>
      <div className="flex flex-wrap gap-2">
        {(['b2c', 'b2b', 'credit_note'] as const).map(kind => <Button key={kind} variant="outline" type="button" disabled={busy}
          onClick={() => void submit(kind)}>{developerDocumentName(kind, isAr)}</Button>)}
        <Button type="button" variant="outline" disabled={busy} onClick={() => void submit('b2b', true)}>
          {isAr ? 'اختبار رفض عنوان خاطئ' : 'Test invalid address rejection'}
        </Button>
      </div>
    </>}
    {!!documents.length && <ul className="divide-y divide-slate-200">
      {documents.map(document => <li key={document.id} className="space-y-2 py-3 text-sm">
        <div className="flex flex-wrap justify-between gap-2">
          <strong>{developerDocumentName(document.kind, isAr)} <bdi>{document.number}</bdi></strong>
          <Link className="text-brand-700 underline" href={`/${locale}/settings/zatca-developer/${encodeURIComponent(document.id)}`}>
            {isAr ? 'معاينة المستند / PDF' : 'Preview document / PDF'}
          </Link>
        </div>
        <p>UUID <bdi className="break-all font-mono">{document.id}</bdi></p>
        <DeveloperDocumentStatus result={document.result} isAr={isAr} />
      </li>)}
    </ul>}
  </Card>;
}
