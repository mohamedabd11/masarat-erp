'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import { useLocale } from 'next-intl';
import { MasaratSupportDetails } from '@/components/public/MasaratSupportDetails';

export default function HelpPage() {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const scope = user ? JSON.stringify([user.uid, user.agencyId]) : '';
  const [contact, setContact] = useState<{ scope: string; nameAr?: string; nameEn?: string; contactEmail?: string; contactPhone?: string; contactHours?: string } | null>(null);
  const [errorScope, setErrorScope] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setContact(null); setErrorScope('');
    if (!scope) return;
    const controller = new AbortController();
    void apiFetch<{ agency: Omit<NonNullable<typeof contact>, 'scope'> }>('/api/settings?view=support', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setContact({ ...data.agency, scope }); })
      .catch(() => { if (!controller.signal.aborted) setErrorScope(scope); });
    return () => controller.abort();
  }, [scope, retry]);
  const ownContact = contact?.scope === scope ? contact : null;

  return (
    <div className="max-w-xl mx-auto space-y-6">

      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          {isAr ? 'الدعم الفني' : 'Technical Support'}
        </h1>

      </div>

      {errorScope === scope && scope && <div role="alert"><p>{isAr ? 'تعذّر تحميل جهة اتصال الوكالة.' : 'Could not load the agency contact.'}</p><button className="underline" onClick={() => setRetry(v => v + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</button></div>}
      {ownContact && (ownContact.contactEmail || ownContact.contactPhone || ownContact.contactHours) && <section className="space-y-2 rounded-xl border bg-white p-5">
        <h2 className="font-bold">{isAr ? 'جهة اتصال وكالتك' : 'Your agency contact'} — {isAr ? ownContact.nameAr : ownContact.nameEn || ownContact.nameAr}</h2>
        {ownContact.contactEmail && <p><a className="underline" href={`mailto:${ownContact.contactEmail}`}>{ownContact.contactEmail}</a></p>}
        {ownContact.contactPhone && <p><a className="underline" href={`tel:${ownContact.contactPhone.replace(/[^+0-9]/g, '')}`} dir="ltr">{ownContact.contactPhone}</a></p>}
        {ownContact.contactHours && <p>{ownContact.contactHours}</p>}
      </section>}
      <MasaratSupportDetails locale={locale}/>

    </div>
  );
}
