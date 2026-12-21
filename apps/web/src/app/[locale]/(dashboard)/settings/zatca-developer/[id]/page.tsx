'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@masarat/firebase';
import { Button } from '@/components/ui/Button';
import { DeveloperDocumentStatus, developerDocumentName, developerTitle, type DeveloperDocument } from '@/components/zatca/DeveloperDocuments';
import { apiFetch } from '@/lib/api-client';
import { formatDateTime } from '@/lib/utils';

export default function DeveloperDocumentPage({ params }: { params: { locale: string; id: string } }) {
  const { id, locale } = params;
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const [document, setDocument] = useState<DeveloperDocument>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    apiFetch<{ documents: DeveloperDocument[] }>('/api/agencies/zatca/developer-documents?id=' + encodeURIComponent(id),
      { signal: controller.signal, cache: 'no-store' })
      .then(data => { if (!controller.signal.aborted) setDocument(data.documents[0]); })
      .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [id, user]);

  return <div className="mx-auto max-w-3xl space-y-4 print:max-w-none">
    <div className="flex items-center justify-between gap-4 print:hidden">
      <Link className="text-brand-700 underline" href={`/${locale}/settings?tab=zatca`}>{isAr ? 'العودة إلى الربط' : 'Back to onboarding'}</Link>
      <Button type="button" disabled={!document} onClick={() => window.print()}>{isAr ? 'طباعة أو حفظ PDF' : 'Print or save PDF'}</Button>
    </div>
    {error ? <p role="alert">{error}</p> : !document ? <p role="status">{isAr ? 'جارٍ تحميل المستند…' : 'Loading document…'}</p> : (
      <article className="space-y-4 border bg-white p-6 text-black print:border-0">
        <p className="border border-amber-600 p-3 font-bold">{developerTitle(isAr)}</p>
        <h1 className="text-xl font-bold">{developerDocumentName(document.kind, isAr)} <bdi>{document.number}</bdi></h1>
        <p>{isAr ? 'تاريخ المستند' : 'Document date'} {formatDateTime(document.createdAt, locale)}</p>
        <p>{isAr ? 'الرقم الضريبي التجريبي' : 'Test VAT number'} <bdi>{document.vatNumber}</bdi></p>
        <p>UUID <bdi className="break-all">{document.id}</bdi></p>
        <dl className="space-y-1 border-y py-3">
          <div className="flex justify-between"><dt>{isAr ? 'قبل الضريبة' : 'Before VAT'}</dt><dd><bdi>100.00 SAR</bdi></dd></div>
          <div className="flex justify-between"><dt>{isAr ? 'الضريبة' : 'VAT'}</dt><dd><bdi>15.00 SAR</bdi></dd></div>
          <div className="flex justify-between font-bold"><dt>{isAr ? 'الإجمالي' : 'Total'}</dt><dd><bdi>115.00 SAR</bdi></dd></div>
        </dl>
        <DeveloperDocumentStatus result={document.result} isAr={isAr} />
      </article>
    )}
  </div>;
}
