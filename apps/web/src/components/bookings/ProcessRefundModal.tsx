'use client';

import { useTreasuryAccount } from '@/components/banking/useTreasuryAccount';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { useLocale } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useProcessRefund } from '@/hooks/useCloudFunctions';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Card } from '@/components/ui/Card';
import { cn, formatCurrency } from '@/lib/utils';
import { X, CheckCircle2, AlertCircle, RotateCcw, AlertTriangle } from 'lucide-react';

const refundSchema = z.object({
  refundAmountSAR: z.coerce.number().min(0),
  cancellationFeeSAR: z.coerce.number().min(0),
  reason: z.string().min(5),
}).refine(d => d.refundAmountSAR >= d.cancellationFeeSAR, {
  message: 'رسوم الإلغاء لا يمكن أن تتجاوز مبلغ الاسترداد',
  path: ['cancellationFeeSAR'],
});

type RefundFormData = z.infer<typeof refundSchema>;

interface ProcessRefundModalProps {
  bookingId: string;
  invoiceId: string;
  agencyId: string;
  paidAmountHalalas: number;
  /** Set when this action cancels the whole invoice, including unpaid AR. */
  cancelledTotalHalalas?: number;
  onClose: () => void;
  onSuccess?: () => void;
}

export function ProcessRefundModal({
  bookingId,
  invoiceId,
  agencyId,
  paidAmountHalalas,
  cancelledTotalHalalas,
  onClose,
  onSuccess,
}: ProcessRefundModalProps) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const { processRefund, loading, error } = useProcessRefund();
  const [success, setSuccess] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [snapshot, setSnapshot] = useState<{ id: string; amount: number } | 'failed' | null>(null);
  const expected = snapshot && snapshot !== 'failed' && snapshot.id === invoiceId ? snapshot.amount : undefined;

  // Keep this snapshot fixed during retries, even when a successful response
  // was lost. A reopened form reads the latest cancellation balance.
  useEffect(() => {
    const controller = new AbortController();
    setSnapshot(null);
    setConfirmed(false);
    apiFetch<{ invoice: { id: string; cancelledHalalas: number } }>(
      `/api/invoices/${encodeURIComponent(invoiceId)}`, { cache: 'no-store', signal: controller.signal },
    ).then(({ invoice }) => {
      if (controller.signal.aborted) return;
      if (invoice.id !== invoiceId || !Number.isSafeInteger(invoice.cancelledHalalas) || invoice.cancelledHalalas < 0) {
        setSnapshot('failed');
        return;
      }
      setSnapshot({ id: invoice.id, amount: invoice.cancelledHalalas });
    }).catch(() => { if (!controller.signal.aborted) setSnapshot('failed'); });
    return () => controller.abort();
  }, [invoiceId]);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<RefundFormData>({
    resolver: zodResolver(refundSchema),
    defaultValues: {
      refundAmountSAR: paidAmountHalalas / 100,
      cancellationFeeSAR: 0,
      reason: '',
    },
  });

  const refundAmountSAR = watch('refundAmountSAR') || 0;
  const cancellationFeeSAR = watch('cancellationFeeSAR') || 0;
  const netRefundSAR = Math.max(0, refundAmountSAR - cancellationFeeSAR);
  const creditNoteSAR = Math.max(
    0,
    (cancelledTotalHalalas !== undefined ? cancelledTotalHalalas / 100 : refundAmountSAR) - cancellationFeeSAR,
  );

  const treasury = useTreasuryAccount('bank_transfer', isAr);

  async function onSubmit(data: RefundFormData) {
    if (expected === undefined || loading) return;
    if (!confirmed) { setConfirmed(true); return; }
    try {
      const grossHalalas = Math.round(data.refundAmountSAR * 100);
      const feeHalalas = Math.round(data.cancellationFeeSAR * 100);
      await processRefund({
        bookingId,
        invoiceId,
        agencyId,
        bankAccountId: treasury.bankAccountId,
        refundAmountHalalas: grossHalalas - feeHalalas,
        cancellationFeeHalalas: feeHalalas,
        cancelledTotalHalalas,
        expectedCancelledHalalas: expected,
        reason: data.reason,
      });
      setSuccess(true);
      onSuccess?.();
      setTimeout(onClose, 2500);
    } catch {
      setConfirmed(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <Card className="relative z-10 w-full sm:max-w-md shadow-2xl animate-slide-up sm:animate-none rounded-t-2xl rounded-b-none sm:rounded-xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <RotateCcw size={20} className="text-red-500" />
            <h2 className="text-lg font-bold text-slate-900">
              {isAr ? 'إصدار استرداد / إلغاء' : 'Process Refund / Cancel'}
            </h2>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 transition-colors">
            <X size={18} />
          </button>
        </div>

        {/* Warning */}
        <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-4 py-3 mb-6">
          <AlertTriangle size={16} className="text-red-600 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-red-700">
            {isAr
              ? cancelledTotalHalalas !== undefined
                ? 'هذا الإجراء لا يمكن التراجع عنه. سيتم إلغاء الحجز بالكامل وإصدار إشعار دائن.'
                : 'هذا الإجراء لا يمكن التراجع عنه. سيتم رد المبلغ المحدد وإصدار إشعار دائن، وسيبقى الحجز فعالاً.'
              : cancelledTotalHalalas !== undefined
                ? 'This action cannot be undone. The booking will be fully cancelled and a credit note issued.'
                : 'This action cannot be undone. The selected amount will be refunded and the booking will remain active.'}
          </p>
        </div>

        {success ? (
          <div className="flex flex-col items-center py-6 text-center">
            <CheckCircle2 size={48} className="text-emerald-500 mb-3" />
            <p className="text-base font-semibold text-slate-900">
              {isAr ? 'تم إصدار إشعار الاسترداد' : 'Refund Credit Note Issued'}
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} onChange={() => setConfirmed(false)} className="space-y-4">
            {snapshot === 'failed' ? (
              <p role="alert" className="text-sm text-red-700">
                {isAr ? 'تعذر التحقق من رصيد الفاتورة. أعد فتح النافذة للمحاولة.' : 'Could not verify the invoice balance. Reopen this form to retry.'}
              </p>
            ) : expected === undefined ? (
              <p role="status">{isAr ? 'جارٍ تحميل بيانات الفاتورة…' : 'Loading invoice details…'}</p>
            ) : expected > 0 && (
              <p role="status" className="text-sm text-amber-800">
                {isAr ? 'سبق إلغاء مبلغ من الفاتورة قدره ' : 'Already cancelled on this invoice: '}
                {formatCurrency(expected, isAr ? 'ar-SA' : 'en-SA')}
              </p>
            )}
            <Input
              label={`${isAr ? 'مبلغ الاسترداد (ريال)' : 'Refund Amount (SAR)'}`}
              type="number"
              step="0.01"
              min="0"
              required
              hint={`${isAr ? 'المدفوع:' : 'Paid:'} ${formatCurrency(paidAmountHalalas, isAr ? 'ar-SA' : 'en-SA')}`}
              error={errors.refundAmountSAR?.message}
              {...register('refundAmountSAR')}
            />
            {treasury.field}

            <Input
              label={`${isAr ? 'رسوم الإلغاء (ريال)' : 'Cancellation Fee (SAR)'}`}
              type="number"
              step="0.01"
              min="0"
              hint={isAr ? 'إن وجدت' : 'If applicable'}
              error={errors.cancellationFeeSAR?.message}
              {...register('cancellationFeeSAR')}
            />

            {/* Net refund summary */}
            <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3">
              <div className="flex justify-between text-sm text-slate-600 mb-1">
                <span>{isAr ? 'المبلغ المسترد' : 'Refund Amount'}</span>
                <span>{formatCurrency(Math.round(refundAmountSAR * 100), isAr ? 'ar-SA' : 'en-SA')}</span>
              </div>
              <div className="flex justify-between text-sm text-slate-600 mb-2">
                <span>{isAr ? 'رسوم الإلغاء' : 'Cancellation Fee'}</span>
                <span>- {formatCurrency(Math.round(cancellationFeeSAR * 100), isAr ? 'ar-SA' : 'en-SA')}</span>
              </div>
              <div className="flex justify-between font-bold text-slate-900 border-t border-slate-200 pt-2">
                <span>{isAr ? 'المبلغ النقدي المسترد' : 'Cash Refund'}</span>
                <span className="text-emerald-600">{formatCurrency(Math.round(netRefundSAR * 100), isAr ? 'ar-SA' : 'en-SA')}</span>
              </div>
              {Math.round(creditNoteSAR * 100) !== Math.round(netRefundSAR * 100) && (
                <div className="flex justify-between text-sm font-semibold text-slate-700 mt-2 pt-2 border-t border-slate-200">
                  <span>{isAr ? 'قيمة الإشعار الدائن' : 'Credit Note Amount'}</span>
                  <span>{formatCurrency(Math.round(creditNoteSAR * 100), isAr ? 'ar-SA' : 'en-SA')}</span>
                </div>
              )}
            </div>

            <div className="space-y-1">
              <label className="block text-sm font-medium text-slate-700">
                {isAr ? 'سبب الإلغاء' : 'Cancellation Reason'}
                <span className="text-red-500 ms-1">*</span>
              </label>
              <textarea
                rows={3}
                placeholder={isAr ? 'اكتب سبب الإلغاء أو الاسترداد...' : 'Enter reason for cancellation or refund...'}
                className={cn(
                  'block w-full rounded-lg border bg-white text-slate-900 text-sm px-3.5 py-2.5 resize-none',
                  'placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent',
                  errors.reason ? 'border-red-400' : 'border-slate-300'
                )}
                {...register('reason')}
              />
              {errors.reason && <p className="text-xs text-red-600">{errors.reason.message}</p>}
            </div>

            {confirmed && !error && (
              <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-700">
                <AlertTriangle size={15} className="flex-shrink-0 mt-0.5" />
                {isAr ? 'اضغط مرة أخرى لتأكيد الإلغاء النهائي' : 'Press again to confirm final cancellation'}
              </div>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
                <AlertCircle size={15} className="flex-shrink-0 mt-0.5" />
                {error}
              </div>
            )}

            <div className="flex gap-3 pt-2">
              <Button type="button" variant="outline" fullWidth onClick={onClose}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </Button>
              <Button type="submit" variant="danger" fullWidth loading={loading} disabled={expected === undefined}>
                {confirmed
                  ? (isAr ? 'تأكيد الإلغاء النهائي' : 'Confirm Final Cancellation')
                  : (isAr ? 'متابعة الاسترداد' : 'Proceed with Refund')}
              </Button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
