'use client';

import { useRef, useState, type FormEvent } from 'react';
import { useTreasuryAccount } from '@/components/banking/useTreasuryAccount';
import { Button } from '@/components/ui/Button';
import { ApiError, apiFetch } from '@/lib/api-client';
import { formatCurrency } from '@/lib/utils';

interface Props {
  invoiceId: string;
  creditHalalas: number;
  locale: string;
  onClose: () => void;
  onRefund: (paidHalalas: number, voucherNumber: string) => void;
}

export function RefundCustomerCreditModal({ invoiceId, creditHalalas, locale, onClose, onRefund }: Props) {
  const isAr = locale === 'ar';
  const [amount, setAmount] = useState((creditHalalas / 100).toFixed(2));
  const [method, setMethod] = useState<'cash' | 'bank_transfer'>('cash');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const treasury = useTreasuryAccount(method, isAr);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    const body = {
      amountHalalas: Math.round(Number(amount) * 100),
      expectedCreditHalalas: creditHalalas,
      method,
      bankAccountId: treasury.bankAccountId,
      reason: reason.trim(),
    };
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint) {
      attempt.current = { fingerprint, key: crypto.randomUUID() };
    }
    try {
      const result = await apiFetch<{ paidHalalas: number; voucherNumber: string }>(`/api/invoices/${invoiceId}/refund-credit`, {
        method: 'POST', body: JSON.stringify({ ...body, idempotencyKey: attempt.current.key }),
      });
      onRefund(result.paidHalalas, result.voucherNumber);
    } catch (err) {
      setError(isAr && err instanceof ApiError ? err.message
        : isAr ? 'تعذّر تسجيل الاسترداد. أعد المحاولة أو حدّث الفاتورة.'
        : 'Could not record the refund. Try again or refresh the invoice.');
    } finally {
      setBusy(false);
    }
  }

  const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm';
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="customer-credit-refund-title">
      <form onSubmit={submit} className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl">
        <h2 id="customer-credit-refund-title" className="text-lg font-bold text-slate-900">
          {isAr ? 'استرداد رصيد العميل الدائن' : 'Refund customer credit'}
        </h2>
        <p className="text-sm text-slate-600">
          {isAr ? 'الرصيد المتاح' : 'Available credit'} {formatCurrency(creditHalalas, isAr ? 'ar-SA' : 'en-SA')}
        </p>
        <label className="block text-sm font-medium">
          {isAr ? 'مبلغ الاسترداد بالريال' : 'Refund amount in SAR'}
          <input className={field} type="number" min="0.01" max={creditHalalas / 100} step="0.01" required
            value={amount} onChange={event => setAmount(event.target.value)} />
        </label>
        <label className="block text-sm font-medium">
          {isAr ? 'طريقة الرد' : 'Refund method'}
          <select className={field} value={method} onChange={event => setMethod(event.target.value === 'cash' ? 'cash' : 'bank_transfer')}>
            <option value="cash">{isAr ? 'نقدًا' : 'Cash'}</option>
            <option value="bank_transfer">{isAr ? 'تحويل بنكي' : 'Bank transfer'}</option>
          </select>
        </label>
        {treasury.field}
        <label className="block text-sm font-medium">
          {isAr ? 'سبب الاسترداد' : 'Reason for refund'}
          <textarea className={field} value={reason} maxLength={500} required onChange={event => setReason(event.target.value)} />
        </label>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
          <Button type="submit" loading={busy}>{isAr ? 'سجّل الاسترداد' : 'Record refund'}</Button>
        </div>
      </form>
    </div>
  );
}
