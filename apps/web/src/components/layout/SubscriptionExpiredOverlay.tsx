'use client';
import { MASARAT_SUPPORT_POLICY, supportPageHref } from '@/lib/support-policy';

import { useState } from 'react';
import { useAuth } from '@masarat/firebase';
import { notifyDataChange } from '@/lib/data-refresh';
import { useLocale } from 'next-intl';
import { LockKeyhole, MessageCircle } from 'lucide-react';
import { useSubscription } from '@/providers/SubscriptionProvider';


export function SubscriptionExpiredOverlay() {
  const locale  = useLocale();
  const isAr    = locale === 'ar';
  const { agencyName, status, plan } = useSubscription();

  const { signOut } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState('');
  async function leave() {
    setLeaving(true); setError('');
    try { await signOut(); } catch { setError(isAr ? 'تعذّر تسجيل الخروج. أعد المحاولة.' : 'Could not sign out. Retry.'); setLeaving(false); }
  }
  const isSuspended = status === 'suspended';

  return (
    <main aria-labelledby="account-status-title" className="min-h-screen flex items-center justify-center bg-slate-950 p-6 text-white" dir={isAr ? 'rtl' : 'ltr'}>
      <div className="w-full max-w-md text-center">

        {/* Icon */}
        <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-red-500/10 border border-red-500/20 mb-6">
          <LockKeyhole size={38} className="text-red-400" />
        </div>

        {/* Title */}
        <h1 id="account-status-title" className="text-2xl font-bold text-white mb-3">
          {isSuspended
            ? (isAr ? 'تم إيقاف الوصول للنظام' : 'System Access Suspended')
            : (isAr ? (plan === 'trial' ? 'انتهت الفترة التجريبية' : 'انتهى الاشتراك') : (plan === 'trial' ? 'Free Trial Ended' : 'Subscription Ended'))}
        </h1>

        {/* Message */}
        <p className="text-slate-400 text-sm leading-relaxed mb-2">
          {isSuspended
            ? (isAr
                ? 'تم إيقاف اشتراك وكالتك مؤقتاً من قبل إدارة النظام.'
                : 'Your agency subscription has been temporarily suspended by the system administrator.')
            : (isAr
                ? (plan === 'trial' ? 'انتهت الفترة التجريبية المجانية.' : 'انتهت مدة اشتراك وكالتك.')
                : (plan === 'trial' ? 'Your free trial period has ended.' : 'Your agency subscription has ended.'))}
        </p>
        <p className="text-slate-300 text-base font-semibold mb-8">
          {MASARAT_SUPPORT_POLICY.subscriptionNotice[isAr?'ar':'en']}
        </p>

        <div className="mb-6 flex flex-wrap justify-center gap-4 text-sm">
          <button type="button" className="rounded-lg border border-slate-500 px-4 py-2" onClick={() => notifyDataChange('/api/settings', 'PATCH')}>{isAr ? 'إعادة التحقق من الحالة' : 'Check status again'}</button>
          <button type="button" disabled={leaving} className="rounded-lg border border-slate-500 px-4 py-2" onClick={() => void leave()}>{isAr ? 'تسجيل الخروج' : 'Sign out'}</button>
        </div>
        {error && <p role="alert" className="mb-4 text-red-300">{error}</p>}
        {/* Agency name */}
        {agencyName && (
          <div className="inline-flex items-center gap-2 px-4 py-2 bg-slate-800/60 border border-slate-700 rounded-xl text-slate-300 text-sm mb-8">
            <span className="text-slate-500">{isAr ? 'الوكالة:' : 'Agency:'}</span>
            <span className="font-semibold">{agencyName}</span>
          </div>
        )}

        {/* CTA buttons */}
        <div className="space-y-3">
          <a
            href={supportPageHref(locale)}
            className="flex items-center justify-center gap-2.5 w-full py-3.5 bg-emerald-500 hover:bg-emerald-400 text-white font-bold rounded-2xl text-sm transition-colors shadow-lg shadow-emerald-900/30"
          >
            <MessageCircle size={18} />
            {MASARAT_SUPPORT_POLICY.subscriptionAction[isAr?'ar':'en']}
          </a>


        </div>

        <p className="text-slate-600 text-xs mt-6">
          {MASARAT_SUPPORT_POLICY.notice[isAr?'ar':'en']}
        </p>
      </div>
    </main>
  );
}
