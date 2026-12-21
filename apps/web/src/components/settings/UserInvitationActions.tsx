'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { apiFetch } from '@/lib/api-client';

export type InvitationStatus = 'pending' | 'activated' | 'disabled';

export function UserInvitationActions({ id, status, isAr, onChange }: {
  id: string; status: InvitationStatus; isAr: boolean; onChange: (status: InvitationStatus) => void;
}) {
  const [action, setAction] = useState<'renew' | 'cancel' | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  function close() {
    setAction(null);
    setLink('');
    setCopied(false);
    setError('');
  }

  async function confirmAction() {
    if (!action || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch<{ status: InvitationStatus; setupLink?: string }>(`/api/users/${id}/invitation`, {
        method: 'POST', body: JSON.stringify({ action }),
      });
      onChange(result.status);
      if (result.setupLink) setLink(result.setupLink);
      else close();
    } catch (err) {
      setError(err instanceof Error ? err.message : (isAr ? 'تعذّر تحديث الدعوة' : 'Could not update the invitation'));
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = status === 'pending' ? (isAr ? 'بانتظار أول دخول' : 'Awaiting first sign-in')
    : status === 'activated' ? (isAr ? 'مفعّلة' : 'Activated') : (isAr ? 'معطّلة' : 'Disabled');
  return (
    <div className="flex flex-wrap items-center gap-2 py-1 text-xs text-slate-600">
      <span>{statusLabel}</span>
      {status === 'pending' && (
        <>
          <Button type="button" size="sm" variant="outline" onClick={() => setAction('renew')}>
            {isAr ? 'رابط تفعيل جديد' : 'New setup link'}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setAction('cancel')}>
            {isAr ? 'إلغاء الدعوة' : 'Cancel invitation'}
          </Button>
        </>
      )}
      {action && (
        <div role="dialog" aria-modal="true" aria-labelledby="invite-action-heading" className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
          <div className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 text-sm shadow-lg">
            <h2 id="invite-action-heading" className="font-bold text-slate-900">
              {action === 'renew' ? (isAr ? 'تجديد رابط التفعيل' : 'Renew setup link') : (isAr ? 'إلغاء الدعوة' : 'Cancel invitation')}
            </h2>
            {link ? (
              <>
                <p>{isAr ? 'انسخ الرابط وأرسله لصاحب الدعوة ليعيّن كلمة المرور.' : 'Copy the link and share it with the invitee to set their password.'}</p>
                <input className="w-full rounded border border-slate-300 p-2" value={link} readOnly
                  aria-label={isAr ? 'رابط التفعيل' : 'Setup link'} dir="ltr" onFocus={event => event.currentTarget.select()} />
              </>
            ) : (
              <p>{action === 'renew'
                ? (isAr ? 'سيظهر رابط صالح للمشاركة مع صاحب الدعوة.' : 'A setup link will be shown for you to share.')
                : (isAr ? 'سيُعطّل حساب الدعوة ولن يتمكن صاحبه من دخول الوكالة.' : 'The invited account will be disabled and lose access to the agency.')}</p>
            )}
            {error && <p role="alert" className="text-red-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={close} disabled={busy}>{isAr ? 'إغلاق' : 'Close'}</Button>
              {link ? (
                <Button type="button" onClick={async () => {
                  try { await navigator.clipboard.writeText(link); setCopied(true); }
                  catch { setError(isAr ? 'يمكنك تحديد الرابط ونسخه يدويًا.' : 'Select the link to copy it manually.'); }
                }}>{copied ? (isAr ? 'تم النسخ' : 'Copied') : (isAr ? 'نسخ الرابط' : 'Copy link')}</Button>
              ) : (
                <Button type="button" loading={busy} onClick={() => void confirmAction()}>{isAr ? 'تأكيد' : 'Confirm'}</Button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
