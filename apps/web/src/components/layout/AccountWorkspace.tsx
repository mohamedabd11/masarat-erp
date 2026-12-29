'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '@masarat/firebase';
import { useLocale } from 'next-intl';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { notifyDataChange } from '@/lib/data-refresh';

function ScopedWorkspace({ children }: { children: ReactNode }) {
  const { accountStatusUnavailable, preserveDrafts } = useSubscription();
  const isAr = useLocale() === 'ar';
  const [resume, setResume] = useState(false);
  useEffect(() => { if (accountStatusUnavailable) setResume(true); }, [accountStatusUnavailable]);
  const paused = accountStatusUnavailable || resume;
  return <>
    {paused && <div role="alert" className="space-y-3 rounded-lg border border-surface-border bg-surface-card p-5 text-content-primary">
      <p>{accountStatusUnavailable
        ? (preserveDrafts
          ? (isAr ? 'تعذّر الاتصال بحسابك. بيانات النموذج تبقى مؤقتًا في هذا التبويب ما دامت جلستك صالحة.' : 'Unable to connect to your account. Form entries remain temporarily in this tab while your session is valid.')
          : (isAr ? 'تعذّر التحقق من حسابك. أعد المحاولة.' : 'Unable to verify your account. Please retry.'))
        : (isAr ? 'عاد الاتصال وتم التحقق من حسابك. يمكنك استئناف النموذج دون إرسال تلقائي.' : 'Connection restored and account verified. Resume your form; nothing is sent automatically.')}</p>
      <button type="button" className="font-medium text-brand-700 underline" onClick={() => {
        if (accountStatusUnavailable) notifyDataChange('/api/settings', 'PATCH');
        else setResume(false);
      }}>{accountStatusUnavailable ? (isAr ? 'إعادة المحاولة' : 'Retry') : (isAr ? 'استئناف' : 'Resume')}</button>
    </div>}
    {/* No storage persistence. Hidden also removes fixed dialogs from focus and
        the accessibility tree. SectionAccess destroys confirmed revoked state. */}
    <div hidden={paused}>{!accountStatusUnavailable || preserveDrafts ? children : null}</div>
  </>;
}

export function AccountWorkspace({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const identity = user ? JSON.stringify([user.uid, user.agencyId, user.claims?.role]) : 'signed-out';
  return <ScopedWorkspace key={identity}>{children}</ScopedWorkspace>;
}
