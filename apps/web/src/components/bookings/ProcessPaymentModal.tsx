'use client';

import { useTreasuryAccount } from '@/components/banking/useTreasuryAccount';

import { useState, useMemo } from 'react';
import { type SubmitHandler, useController, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useProcessPayment, type ProcessPaymentResponse } from '@/hooks/useCloudFunctions';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Card } from '@/components/ui/Card';
import { cn, formatCurrency } from '@/lib/utils';
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { X, CheckCircle2, AlertCircle, Receipt, Printer } from 'lucide-react';

function buildPaymentSchema(maxSAR: number) {
  return z.object({
    amountSAR: z.coerce.number().min(0.01).max(maxSAR, `لا يمكن تجاوز المبلغ المتبقي`),
    paymentMethod: z.enum(['cash', 'bank_transfer', 'card', 'online']),
    reference: z.string().optional(),
    notes: z.string().optional(),
  });
}

type PaymentFormData = z.infer<ReturnType<typeof buildPaymentSchema>>;

interface ProcessPaymentModalProps {
  bookingId?: string;
  invoiceId: string;
  agencyId: string;
  remainingDueHalalas: number;
  onClose: () => void;
  onSuccess?: (remainingDue: number, current?: ProcessPaymentResponse['currentInvoice']) => void;
}

export function ProcessPaymentModal({
  bookingId,
  invoiceId,
  agencyId,
  remainingDueHalalas,
  onClose,
  onSuccess,
}: ProcessPaymentModalProps) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const { processPayment, loading, error, data: payment } = useProcessPayment();
  const paymentSchema = useMemo(() => buildPaymentSchema(remainingDueHalalas / 100), [remainingDueHalalas]);
  const [success, setSuccess] = useState(false);
  const [settled,setSettled]=useState<{scope:string;remaining:number}|null>(null);
  const displayRemaining=settled?.scope===`${agencyId}:${invoiceId}`?settled.remaining:remainingDueHalalas;
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [receiptNumber, setReceiptNumber] = useState<string | null>(null);

  const {
    control,
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors },
  } = useForm<PaymentFormData>({
    resolver: zodResolver(paymentSchema),
    defaultValues: {
      amountSAR: remainingDueHalalas / 100,
    },
  });
  const { field: methodField } = useController({ control, name: 'paymentMethod' });
  const paymentMethod = methodField.value ?? '';

  const amountSAR = watch('amountSAR') || 0;
  const amountHalalas = Math.round(amountSAR * 100);

  const treasury = useTreasuryAccount(paymentMethod, isAr);

  const onSubmit: SubmitHandler<PaymentFormData> = async (data, event) => {
    if (new FormData(event?.target).get('paymentMethod') !== data.paymentMethod) {
      setError('paymentMethod', { message: isAr ? 'أعد اختيار طريقة الدفع' : 'Select the payment method again' });
      return;
    }

    try {
      const result = await processPayment({
        bookingId,
        invoiceId,
        agencyId,
        amountHalalas: Math.round(data.amountSAR * 100),
        bankAccountId: treasury.bankAccountId,
        paymentMethod: data.paymentMethod,
        reference: data.reference,
        notes: data.notes,
      });
      setPaymentId(result.paymentId);
      setReceiptNumber(result.receiptNumber ?? null);
      setSettled({scope:`${agencyId}:${invoiceId}`,remaining:result.remainingDueHalalas});
      setSuccess(true);
      onSuccess?.(result.remainingDueHalalas, result.currentInvoice);
    } catch {
      // error state handled by hook
    }
  };

  const paymentMethodOptions = [
    { value: 'cash',           label: isAr ? 'نقداً' : 'Cash' },
    { value: 'bank_transfer',  label: isAr ? 'تحويل بنكي' : 'Bank Transfer' },
    { value: 'card',           label: isAr ? 'بطاقة ائتمان' : 'Credit/Debit Card' },
    { value: 'online',         label: isAr ? 'دفع إلكتروني' : 'Online Payment' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="fixed inset-0 bg-black/50" onClick={loading ? undefined : onClose} />
      <Card className="relative z-10 w-full sm:max-w-md shadow-2xl animate-slide-up sm:animate-none rounded-t-2xl rounded-b-none sm:rounded-xl max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <Receipt size={20} className="text-brand-600" />
            <h2 className="text-lg font-bold text-slate-900">
              {isAr ? 'تسجيل دفعة' : 'Record Payment'}
            </h2>
          </div>
          <button
            type="button"
            aria-label={isAr ? 'إغلاق تسجيل الدفعة' : 'Close payment'}
            disabled={loading}
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Remaining due */}
        <div className={cn(
          'rounded-xl p-4 mb-6',
          displayRemaining > 0 ? 'bg-amber-50 border border-amber-200' : 'bg-emerald-50 border border-emerald-200'
        )}>
          <p className="text-xs text-slate-500 mb-1">
            {isAr ? 'المبلغ المتبقي' : 'Remaining Due'}
          </p>
          <p className={cn(
            'text-2xl font-bold',
            displayRemaining > 0 ? 'text-amber-700' : 'text-emerald-700'
          )}>
            {formatCurrency(displayRemaining, isAr ? 'ar-SA' : 'en-SA')}
          </p>
        </div>

        {success ? (
          <div className="flex flex-col items-center py-6 text-center gap-4">
            <CheckCircle2 size={48} className="text-emerald-500" />
            <div>
              <p className="text-base font-semibold text-slate-900">
                {payment?.recovered
                  ? (isAr ? 'استُعيد سند القبض السابق' : 'Previous receipt recovered')
                  : (isAr ? 'تم تسجيل الدفعة بنجاح' : 'Payment Recorded Successfully')}
              </p>
              <p className="text-2xl font-black text-emerald-700 tabular-nums mt-1">
                {formatCurrency(amountHalalas, isAr ? 'ar-SA' : 'en-SA')}
              </p>
              {receiptNumber && (
                <p className="text-xs text-slate-400 font-mono mt-1">
                  {isAr ? 'رقم السند:' : 'Receipt No:'} {receiptNumber}
                </p>
              )}
            </div>
            <div className="flex flex-col gap-2 w-full pt-2">
              {paymentId && (
                <Link
                  href={`/${locale}/payments/${paymentId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <button
                    type="button"
                    className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 transition-colors"
                  >
                    <Printer size={15} />
                    {isAr ? 'طباعة سند القبض' : 'Print Receipt Voucher'}
                  </button>
                </Link>
              )}
              <button
                type="button"
                onClick={onClose}
                className="w-full px-4 py-2.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                {isAr ? 'إغلاق' : 'Close'}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <Input
              label={`${isAr ? 'المبلغ (ريال)' : 'Amount (SAR)'}`}
              type="number"
              step="0.01"
              min="0.01"
              required
              error={errors.amountSAR?.message}
              hint={isAr
                ? `الحد الأقصى: ${formatCurrency(remainingDueHalalas, 'ar-SA')}`
                : `Max: ${formatCurrency(remainingDueHalalas, 'en-SA')}`}
              {...register('amountSAR')}
            />

            <Select
              {...methodField}
              value={paymentMethod}
              label={isAr ? 'طريقة الدفع' : 'Payment Method'}
              placeholder={isAr ? 'اختر طريقة الدفع' : 'Select a payment method'}
              required
              options={paymentMethodOptions}
              error={errors.paymentMethod?.message}
            />
            {treasury.field}

            <Input
              label={isAr ? 'رقم المرجع / الإيصال' : 'Reference / Receipt #'}
              placeholder={isAr ? 'اختياري' : 'Optional'}
              {...register('reference')}
            />

            <Input
              label={isAr ? 'ملاحظات' : 'Notes'}
              placeholder={isAr ? 'اختياري' : 'Optional'}
              {...register('notes')}
            />

            {amountHalalas > displayRemaining && <p role="alert" className="text-sm text-red-700">{isAr ? 'لا يمكن تجاوز المبلغ المتبقي' : 'Amount exceeds the remaining balance'}</p>}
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
              <Button type="submit" fullWidth loading={loading} disabled={!Number.isSafeInteger(amountHalalas) || amountHalalas <= 0 || amountHalalas > displayRemaining || !paymentMethod}>
                {loading
                  ? (isAr ? 'جارٍ التسجيل...' : 'Processing...')
                  : (isAr ? 'تسجيل الدفعة' : 'Record Payment')}
              </Button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
