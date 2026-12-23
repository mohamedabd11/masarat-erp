'use client';

import { useTreasuryAccount } from '@/components/banking/useTreasuryAccount';

import { useRef, useState, useEffect } from 'react';
import { useLocale } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Card } from '@/components/ui/Card';
import { formatCurrency } from '@/lib/utils';
import { apiFetch } from '@/lib/api-client';
import { SUPPLIER_PAYMENT_EXPENSE_ACCOUNT } from '@/lib/gl-accounts';
import { SupplierPicker, type SupplierOption } from '@/components/suppliers/SupplierPicker';
import { X, CheckCircle2, AlertCircle, Printer, Banknote } from 'lucide-react';

const schema = z.object({
  payeeName:       z.string().trim(),
  expenseCategory: z.enum(['supplier', 'operational', 'salaries', 'office', 'other']),
  amountSAR:       z.coerce.number().min(0.01),
  paymentMethod:   z.enum(['cash', 'bank_transfer', 'card', 'online', 'check']),
  reference:       z.string().optional(),
  notes:           z.string().optional(),
}).refine(data => data.expenseCategory === 'supplier' || data.payeeName.length > 0, {
  path: ['payeeName'], message: 'مطلوب',
});

type FormData = z.infer<typeof schema>;

interface SupplierPaymentModalProps {
  bookingId?: string;
  agencyId:   string;
  onClose:    () => void;
  onSuccess?: () => void;
}

export function SupplierPaymentModal({
  bookingId,
  agencyId,
  onClose,
  onSuccess,
}: SupplierPaymentModalProps) {
  const locale = useLocale();
  const isAr   = locale === 'ar';

  const [preview, setPreview] = useState<{ supplierId: string; payableHalalas: number; suggestedHalalas: number; bookingRemainingHalalas?: number } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [advanceAcknowledged, setAdvanceAcknowledged] = useState(false);
  const [bookingSupplierName, setBookingSupplierName] = useState('');
  const [supplierOption, setSupplierOption] = useState<SupplierOption | null>(null);
  const [defaultAmountSAR,  setDefaultAmountSAR]  = useState(0);
  const [bookingNumber,     setBookingNumber]      = useState('');
  const [loadingBooking,    setLoadingBooking]     = useState(!!bookingId);
  const [saving,            setSaving]             = useState(false);
  const [saveError,         setSaveError]          = useState('');
  const [recordId,          setRecordId]           = useState<string | null>(null);
  const [voucherNumber,     setVoucherNumber]      = useState('');

  // Default the full booking cost only when its cost lines belong to one supplier.
  useEffect(() => {
    if (!bookingId) return;
    let cancelled = false;
    async function load() {
      try {
        const data = await apiFetch<{ booking: Record<string, unknown> }>(`/api/bookings/${bookingId}`);
        if (cancelled) return;
        const b = data.booking;
        const supplierId = typeof b['supplierId'] === 'string' ? b['supplierId'] : null;
        const supplierName = typeof b['supplierName'] === 'string' ? b['supplierName'] : '';
        setBookingSupplierName(supplierName);
        if (supplierId) {
          setSupplierOption({ id: supplierId, nameAr: supplierName || supplierId });

        }
        setBookingNumber((b['bookingNumber'] as string) ?? '');
      } catch (err) {
        if (!cancelled) setSaveError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoadingBooking(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [bookingId]);

  const {
    register,
    handleSubmit,
    watch,
    reset,
    setValue,
    formState: { errors },
  } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      payeeName:       '',
      expenseCategory: bookingId ? 'supplier' : undefined,
      paymentMethod:   'bank_transfer',
      amountSAR:       undefined,
    },
  });

  useEffect(() => {
    if (defaultAmountSAR) {
      reset(prev => ({ ...prev, amountSAR: defaultAmountSAR }));
    }
  }, [defaultAmountSAR, reset]);

  const category = watch('expenseCategory');
  const supplier = category === 'supplier';
  const expenseAccount = SUPPLIER_PAYMENT_EXPENSE_ACCOUNT[category];
  const method = watch('paymentMethod');
  const amountSAR     = watch('amountSAR') || 0;
  const amountHalalas = Math.round(amountSAR * 100);

  const bookingRemaining = preview?.bookingRemainingHalalas;
  const exceedsBooking = supplier && bookingRemaining != null && amountHalalas > bookingRemaining;
  const advanceHalalas = supplier && preview && preview.supplierId === supplierOption?.id ? Math.max(0, amountHalalas - preview.payableHalalas) : 0;
  useEffect(() => {
    setAdvanceAcknowledged(false);
  }, [supplierOption?.id, amountHalalas]);
  useEffect(() => {
    setPreview(null);
    if (!supplier || !supplierOption?.id) return;
    const controller = new AbortController();
    setLoadingPreview(true);
    setSaveError('');
    const id = supplierOption.id;
    void apiFetch<{ payableHalalas: number; suggestedHalalas: number; bookingRemainingHalalas?: number }>(`/api/supplier-payments/preview?supplierId=${encodeURIComponent(id)}${bookingId ? '&bookingId=' + encodeURIComponent(bookingId) : ''}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setPreview({ ...result, supplierId: id }); setDefaultAmountSAR(result.suggestedHalalas / 100); setValue('amountSAR', result.suggestedHalalas / 100); } })
      .catch(error => { if (!controller.signal.aborted) setSaveError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoadingPreview(false); });
    return () => controller.abort();
  }, [supplier, supplierOption?.id, bookingId, agencyId, setValue]);

  const attempt = useRef(crypto.randomUUID());
  const treasury = useTreasuryAccount(watch('paymentMethod'), isAr);

  async function onSubmit(data: FormData) {
    const selectedSupplier = data.expenseCategory === 'supplier' ? supplierOption : null;
    if (data.expenseCategory === 'supplier' && !selectedSupplier) return;
    if (selectedSupplier && (preview?.supplierId !== selectedSupplier.id || loadingPreview || exceedsBooking || (advanceHalalas > 0 && !advanceAcknowledged))) return;
    setSaving(true);
    setSaveError('');
    try {
      const result = await apiFetch<{ id: string; voucherNumber: string }>('/api/supplier-payments/create', {
        method: 'POST',
        body: JSON.stringify({
          payeeName:       selectedSupplier ? undefined : data.payeeName,
          supplierId:      selectedSupplier?.id,
          ...(advanceHalalas > 0 && advanceAcknowledged ? { supplierAdvanceAcknowledgedHalalas: advanceHalalas } : {}),
          expenseCategory: data.expenseCategory,
          amountHalalas:   Math.round(data.amountSAR * 100),
          idempotencyKey: attempt.current,
          bankAccountId: treasury.bankAccountId,
          paymentMethod:   data.paymentMethod,
          reference:       data.reference,
          notes:           data.notes,
          bookingId:       bookingId,
          bookingNumber:   bookingNumber || undefined,
        }),
      });
      setRecordId(result.id);
      setVoucherNumber(result.voucherNumber);
      onSuccess?.();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : (isAr ? 'حدث خطأ أثناء الحفظ' : 'Save error'));
    } finally {
      setSaving(false);
    }
  }

  const categoryOptions = [
    { value: 'supplier',    label: isAr ? 'مورد خدمة'          : 'Service Supplier'   },
    { value: 'operational', label: isAr ? 'مصاريف تشغيلية'     : 'Operating Expenses'  },
    { value: 'salaries',    label: isAr ? 'رواتب وأجور'         : 'Salaries & Wages'   },
    { value: 'office',      label: isAr ? 'مصاريف مكتبية'       : 'Office Expenses'     },
    { value: 'other',       label: isAr ? 'أخرى'                : 'Other'               },
  ];

  const paymentMethodOptions = [
    { value: 'cash',          label: isAr ? 'نقداً'          : 'Cash'          },
    { value: 'bank_transfer', label: isAr ? 'تحويل بنكي'    : 'Bank Transfer'  },
    { value: 'card',          label: isAr ? 'بطاقة ائتمان'  : 'Credit Card'   },
    { value: 'online',        label: isAr ? 'دفع إلكتروني'  : 'Online'        },
    { value: 'check',         label: isAr ? 'شيك'            : 'Cheque'        },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="fixed inset-0 bg-black/50" onClick={onClose} />
      <Card className="relative z-10 w-full sm:max-w-md shadow-2xl animate-slide-up sm:animate-none rounded-t-2xl rounded-b-none sm:rounded-xl max-h-[92vh] overflow-y-auto">

        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <Banknote size={20} className="text-red-600" />
            <h2 className="text-lg font-bold text-slate-900">
              {isAr ? 'تسجيل سند صرف' : 'Record Payment Voucher'}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {recordId ? (
          /* ── Success state ─────────────────────────────────────────────── */
          <div className="flex flex-col items-center py-6 text-center gap-4">
            <CheckCircle2 size={48} className="text-emerald-500" />
            <div>
              <p className="text-base font-semibold text-slate-900">
                {isAr ? 'تم تسجيل سند الصرف بنجاح' : 'Payment Voucher Recorded Successfully'}
              </p>
              {voucherNumber && (
                <p className="text-sm font-mono text-slate-500 mt-0.5">{voucherNumber}</p>
              )}
              <p className="text-2xl font-black text-red-700 tabular-nums mt-1">
                {formatCurrency(amountHalalas, isAr ? 'ar-SA' : 'en-SA')}
              </p>
            </div>
            <div className="flex flex-col gap-2 w-full pt-2">
              <Link
                href={`/${locale}/supplier-payments/${recordId}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <button
                  type="button"
                  className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-lg bg-red-600 text-white text-sm font-semibold hover:bg-red-700 transition-colors"
                >
                  <Printer size={15} />
                  {isAr ? 'طباعة سند الصرف' : 'Print Payment Voucher'}
                </button>
              </Link>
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
          /* ── Form ──────────────────────────────────────────────────────── */
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {supplier ? (
              <>
                <SupplierPicker isAr={isAr} scope="supplier-payments" value={supplierOption}
                  required disabled={loadingBooking || saving} onChange={option => {
                    if (option?.id !== supplierOption?.id && amountSAR === defaultAmountSAR) {
                      setValue('amountSAR', 0);
                    }
                    setSupplierOption(option);
                  }} />
                {!supplierOption && bookingSupplierName && (
                  <p className="text-xs text-slate-500">{isAr ? 'اسم المورد في الحجز' : 'Supplier name on booking'} · {bookingSupplierName}</p>
                )}
              </>
            ) : <Input
              label={isAr ? 'صُرف لـ (الجهة المستفيدة)' : 'Paid To (Payee)'}
              placeholder={isAr ? 'اسم الجهة المستفيدة' : 'Payee name'}
              required
              error={errors.payeeName?.message}
              disabled={loadingBooking}
              {...register('payeeName')}
            />}

            <Select
              label={isAr ? 'نوع المصروف' : 'Expense Category'}
              required
              placeholder={isAr ? 'اختر التصنيف المحاسبي' : 'Select an accounting category'}
              options={categoryOptions}
              hint={expenseAccount ? `${isAr ? 'الحساب المدين' : 'Debit account'} ${expenseAccount.code} — ${isAr ? expenseAccount.ar : expenseAccount.en}` : undefined}
              error={errors.expenseCategory?.message}
              {...register('expenseCategory')}
            />

            <Input
              label={`${isAr ? 'المبلغ المدفوع (ريال)' : 'Amount Paid (SAR)'}`}
              type="number"
              step="0.01"
              min="0.01"
              required
              defaultValue={defaultAmountSAR || undefined}
              error={errors.amountSAR?.message}
              {...register('amountSAR')}
            />

            <Select
              label={isAr ? 'طريقة الدفع' : 'Payment Method'}
              required
              options={paymentMethodOptions}
              error={errors.paymentMethod?.message}
              {...register('paymentMethod')}
            />
            {supplier && <p className="text-xs text-slate-600">{isAr ? 'لسداد مورد بشيك استخدم سجل الشيكات.' : 'Use the cheque register to pay a supplier by cheque.'}</p>}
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

            {supplier && preview && <p className="text-sm text-slate-600">{isAr ? 'المستحق للمورد: ' : 'Supplier payable: '}{formatCurrency(preview.payableHalalas, locale)} SAR</p>}
            {supplier && bookingRemaining != null && <p className="text-sm text-slate-600">{isAr ? 'متبقي هذا الحجز لدى المورد: ' : 'Remaining for this booking and supplier: '}{formatCurrency(bookingRemaining, locale)} SAR</p>}
            {exceedsBooking && <p role="alert" className="text-sm text-red-700">{isAr ? 'المبلغ يتجاوز متبقي الحجز. سجّل الدفعة المقدمة من سند صرف مستقل.' : 'The amount exceeds the booking balance. Use a standalone voucher for an advance.'}</p>}
            {supplier && !exceedsBooking && advanceHalalas > 0 && <label className="flex items-start gap-2 rounded bg-amber-50 p-3 text-sm">
              <input type="checkbox" checked={advanceAcknowledged} onChange={e => setAdvanceAcknowledged(e.target.checked)} />
              <span>{isAr ? 'أقرّ تسجيل الزيادة على حساب المورد (رصيد مدين): ' : 'Record the excess on the supplier account (debit balance): '}{formatCurrency(advanceHalalas, locale)} SAR</span>
            </label>}
            {loadingPreview && <p role="status">{isAr ? 'جارٍ حساب المستحق…' : 'Calculating payable…'}</p>}
            {saveError && (
              <div className="flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
                <AlertCircle size={15} className="flex-shrink-0 mt-0.5" />
                {saveError}
              </div>
            )}

            <div className="flex gap-3 pt-2">
              <Button type="button" variant="outline" fullWidth onClick={onClose}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </Button>
              <Button type="submit" disabled={loadingBooking || loadingPreview || (supplier && (method === 'check' || !supplierOption || preview?.supplierId !== supplierOption.id || exceedsBooking || (advanceHalalas > 0 && !advanceAcknowledged)))} fullWidth loading={saving}>
                {saving
                  ? (isAr ? 'جارٍ التسجيل...' : 'Processing...')
                  : (isAr ? 'تسجيل السند' : 'Record Voucher')}
              </Button>
            </div>
          </form>
        )}
      </Card>
    </div>
  );
}
