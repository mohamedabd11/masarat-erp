'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';

export function BookingCancellationDialog({ isAr, line, onClose, onConfirm }: {
  isAr: boolean; line?: boolean; onClose: () => void; onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !reason.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onConfirm(reason.trim());
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      setError(isAr ? (/\p{Script=Arabic}/u.test(message) ? message : 'تعذّر تسجيل الإلغاء') : message || 'Could not record the cancellation');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="booking-cancel-title">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl">
        <h2 id="booking-cancel-title" className="text-lg font-bold text-slate-900">
          {line ? (isAr ? 'إلغاء بند الحجز' : 'Cancel booking item') : (isAr ? 'إلغاء الحجز' : 'Cancel booking')}
        </h2>
        <label className="block text-sm font-medium">
          {isAr ? 'سبب الإلغاء' : 'Cancellation reason'}
          <textarea className="mt-1 w-full rounded-lg border border-slate-300 p-2" value={reason} required maxLength={500}
            onChange={event => setReason(event.target.value)} />
        </label>
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{isAr ? 'رجوع' : 'Back'}</Button>
          <Button type="submit" variant="danger" loading={busy}>{isAr ? 'تأكيد الإلغاء' : 'Confirm cancellation'}</Button>
        </div>
      </form>
    </div>
  );
}
