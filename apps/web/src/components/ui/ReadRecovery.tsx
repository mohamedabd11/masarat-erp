'use client';

import type { ReactNode } from 'react';
import { ApiError } from '@/lib/api-client';

export function ReadRecovery({ error, pending = false, retained = false, retry, isAr, notFound, children }: {
  error: unknown; pending?: boolean; retained?: boolean; retry: () => void; isAr: boolean; notFound?: string; children?: ReactNode;
}) {
  const status = error instanceof ApiError ? error.status : null;
  const message = status === 404 ? (notFound ?? (isAr ? 'المستند غير موجود' : 'Document not found'))
    : status === 401 ? (isAr ? 'انتهت الجلسة. سجل الدخول مجددًا.' : 'Your session has expired. Sign in again.')
    : status === 403 ? (isAr ? 'لم يعد الوصول إلى هذه البيانات مسموحًا.' : 'Access to this data is no longer permitted.')
    : retained
      ? (isAr ? 'تعذّر تحديث البيانات. النموذج المفتوح يبقى مؤقتًا في هذا التبويب؛ أعد المحاولة قبل المتابعة.'
        : 'Unable to refresh data. The open form remains temporarily in this tab; retry before continuing.')
      : (isAr ? 'تعذّر تحميل البيانات. أعد المحاولة.' : 'Unable to load data. Please retry.');
  return <>
    {!!error && <div role="alert" className="space-y-3 rounded-xl border border-surface-border bg-surface-card p-5 text-content-primary">
      <p>{message}</p>
      <button type="button" disabled={pending} onClick={retry} className="text-brand-700 underline disabled:opacity-60">
        {pending ? (isAr ? 'جارٍ التحديث…' : 'Refreshing…') : (isAr ? 'إعادة المحاولة' : 'Retry')}
      </button>
    </div>}
    <div ref={node => { if (node) node.inert = pending; }} hidden={!!error} aria-busy={pending || undefined}>{children}</div>
  </>;
}
