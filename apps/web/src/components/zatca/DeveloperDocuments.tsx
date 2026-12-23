'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { apiFetch } from '@/lib/api-client';
import type { ZatcaDeveloperAccess } from '@/lib/zatca-developer-access';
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

interface DeveloperProfile {
  status: string;
  errorMessage: string | null;
  hasCertificate: boolean;
  certificateExpiry: string | null;
  onboardedAt: string | null;
}

export function DeveloperDocuments({ locale }: { locale: string }) {
  const isAr = locale === 'ar';
  const [access, setAccess] = useState<ZatcaDeveloperAccess | null>(null);
  const [profile, setProfile] = useState<DeveloperProfile>();
  const [documents, setDocuments] = useState<DeveloperDocument[]>([]);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const generation = useRef<symbol | null>(null);

  // Discover access independently of the general settings snapshot. A denied
  // or failed request must explain the missing panel, not silently hide it.
  const load = useCallback(async () => {
    const current = Symbol('developer-data');
    generation.current = current;
    setLoading(true);
    setLoadError('');
    setProfile(undefined);
    try {
      const eligibility = await apiFetch<ZatcaDeveloperAccess>('/api/agencies/zatca/developer-access', {cache: 'no-store'});
      if (current !== generation.current) return;
      if (typeof eligibility?.available !== 'boolean' || !['available', 'preview_required', 'admin_required', 'agency_not_allowed'].includes(eligibility.reason) || eligibility.available !== (eligibility.reason === 'available')) throw new Error(isAr ? 'تعذر قراءة إتاحة بيئة المطورين' : 'Invalid developer access response');
      setAccess(eligibility);
      if (!eligibility.available) { setDocuments([]); return; }
      const [nextProfile, data] = await Promise.all([
        apiFetch<DeveloperProfile>('/api/agencies/zatca/status?environment=developer', {cache: 'no-store'}),
        apiFetch<{documents: DeveloperDocument[]}>(path, {cache: 'no-store'}),
      ]);
      if (current !== generation.current) return;
      if (!Array.isArray(data.documents)) throw new Error(isAr ? 'تعذر قراءة مستندات المطورين' : 'Invalid developer documents response');
      setProfile(nextProfile);
      setDocuments(data.documents);
      setError(current => current || (nextProfile.errorMessage ?? ''));
    } catch (err) {
      if (current === generation.current) {
        setDocuments([]);
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    void load();
    return () => { generation.current = null; };
  }, [load]);

  async function onboard() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const completing = profile?.status === 'compliance';
      await apiFetch('/api/agencies/zatca/' + (completing ? 'complete-onboarding' : 'onboard'), {
        method: 'POST', body: JSON.stringify({environment: 'developer'}),
      });
      setNotice(completing
        ? (isAr ? 'اكتمل تأهيل بيئة المطورين' : 'Developer onboarding complete')
        : (isAr ? 'صدرت شهادة الامتثال التجريبية' : 'Test compliance certificate issued'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      await load();
      setBusy(false);
    }
  }

  async function submit(kind: ZatcaDeveloperKind, invalidAddress = false) {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const {document} = await apiFetch<{document: DeveloperDocument}>(path, {
        method: 'POST', body: JSON.stringify({kind, invalidAddress}),
      });
      setDocuments(current => [document, ...current.filter(item => item.id !== document.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }

  const deniedMessage = access && !access.available ? ({
    admin_required: isAr ? 'إدارة بيئة المطورين تتطلب صلاحية المالك أو المدير.' : 'Developer sandbox management requires owner or admin access.',
    preview_required: isAr ? 'بيئة المطورين متاحة في نسخة المعاينة فقط؛ هذه النسخة غير مهيأة لها.' : 'The developer sandbox is available only in a preview deployment; this deployment is not configured for it.',
    agency_not_allowed: isAr ? 'لم تُفعّل بيئة المطورين لهذه الوكالة في إعدادات المعاينة. يلزم تفعيل وكالة الاختبار الحالية قبل الإرسال.' : 'This agency is not enabled for the developer sandbox in preview settings. Enable the current test agency before submitting.',
    available: '',
  })[access.reason] : '';
  const status = profile?.status;
  return <section className="min-w-0 [overflow-wrap:anywhere]" aria-label={isAr ? 'بيئة مطوري ZATCA' : 'ZATCA developer sandbox'} data-testid="zatca-developer-panel"><Card className="space-y-4">
    <div className="flex flex-wrap justify-between gap-3">
      <h2 className="font-semibold">{isAr ? 'مطورين ZATCA — بيانات وهمية' : 'ZATCA Developer Sandbox — synthetic data'}</h2>
      <Button variant="outline" type="button" disabled={loading || busy} onClick={() => { setError(''); void load(); }}>
        {isAr ? 'إعادة تحميل بيانات المطورين' : 'Reload developer data'}
      </Button>
    </div>
    <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm font-medium text-amber-900">{developerTitle(isAr)}</p>
    {loading && <p role="status">{isAr ? 'جارٍ تحميل إتاحة المطورين وحالة التأهيل…' : 'Loading developer access and onboarding status…'}</p>}
    {loadError && <div role="alert" className="text-red-700"><p>{isAr ? 'تعذر تحميل بيانات بيئة المطورين: ' : 'Unable to load developer data: '}{loadError}</p></div>}
    {!loading && !loadError && deniedMessage && <div role="status" className="rounded border border-amber-200 p-3 text-sm">
      <p>{deniedMessage}</p>
      {access?.reason === 'agency_not_allowed' && <p>{isAr ? 'معرّف الوكالة الحالية للدعم: ' : 'Current agency ID for support: '}<bdi className="font-mono">{access.agencyId}</bdi></p>}
    </div>}
    {!loading && !loadError && access?.available && <>
      {status && status !== 'production' && <Button type="button" onClick={() => void onboard()} loading={busy}>
        {status === 'compliance'
          ? (isAr ? 'فحص الامتثال وطلب الشهادة النهائية' : 'Check compliance and request final test certificate')
          : (isAr ? 'طلب شهادة امتثال ببيانات الاختبار' : 'Request compliance certificate with test data')}
      </Button>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
      {profile?.hasCertificate && <p className="text-sm">
        {isAr ? 'شهادة توقيع المطورين محفوظة' : 'Developer signing certificate is stored'}
        {profile.certificateExpiry && <> · {isAr ? 'تنتهي في ' : 'Expires '}<time dateTime={profile.certificateExpiry}>{new Date(profile.certificateExpiry).toLocaleDateString(isAr ? 'ar-SA' : 'en-US')}</time></>}
      </p>}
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
    </>}
  </Card></section>;
}
