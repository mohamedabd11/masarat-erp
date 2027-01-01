'use client';

import { useAuth } from '@masarat/firebase';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { useWorkspaceRead } from '@/hooks/useWorkspaceRead';
import { ReadRecovery } from '@/components/ui/ReadRecovery';

import { useState, useEffect, type Dispatch, type SetStateAction } from 'react';
import Link from 'next/link';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { apiFetch, ApiError } from '@/lib/api-client';
import { Button } from '@/components/ui/Button';
import { BookingStatusBadge } from '@/components/ui/StatusBadge';
import { Spinner } from '@/components/ui/Spinner';
import { formatCurrency, formatDate } from '@/lib/utils';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { collectibleBalance } from '@/lib/invoice-presentation';
import { bookingSaleAmounts, bookingServiceName } from '@/lib/booking-voucher';
import { BookingActions } from './BookingActions';
import { BookingPassengersSection } from './BookingPassengersSection';
import { BookingMessagesSection } from './BookingMessagesSection';
import { BookingLinesSection } from './BookingLinesSection';
import { BookingCancellationDialog } from './BookingCancellationDialog';
import { BookingPaymentPlanSection } from './BookingPaymentPlanSection';
import { DocumentsSection } from '@/components/ui/DocumentsSection';
import {
  ArrowRight, ArrowLeft, FileText, User, MapPin, Receipt, Printer,
  TrendingDown, Banknote, CreditCard, Building2, Globe, FileCheck2, ArrowUpRight,
  CheckCircle2, Circle, Clock, BadgeCheck,
} from 'lucide-react';

// ─── Booking Progress Stepper ─────────────────────────────────────────────────

type StepStatus = 'done' | 'current' | 'partial' | 'pending' | 'closed';

interface Step {
  labelAr: string;
  labelEn: string;
  status:  StepStatus;
  subAr?:  string;
  subEn?:  string;
}

function BookingProgressStepper({
  steps, isAr,
}: { steps: Step[]; isAr: boolean }) {
  return (
    <div className="relative flex items-start justify-between gap-0">
      {steps.map((step, idx) => {
        const isLast = idx === steps.length - 1;
        const { status } = step;

        const circleClass =
          status === 'done'    ? 'bg-emerald-500 border-emerald-500 text-white' :
          status === 'partial' ? 'bg-amber-400   border-amber-400   text-white' :
          status === 'current' ? 'bg-brand-600   border-brand-600   text-white' :
          status === 'closed'  ? 'bg-rose-50 border-rose-300 text-rose-700' :
                                 'bg-white        border-slate-200   text-slate-400';

        const lineClass = status === 'done' ? 'bg-emerald-400' : 'bg-slate-200';

        const labelClass =
          status === 'done'    ? 'text-emerald-700 font-semibold' :
          status === 'partial' ? 'text-amber-600 font-semibold' :
          status === 'current' ? 'text-brand-700 font-semibold' :
          status === 'closed'  ? 'text-rose-700 font-semibold' :
                                 'text-slate-400';

        const Icon =
          status === 'done'    ? CheckCircle2 :
          status === 'partial' ? Clock :
          status === 'current' ? Circle :
                                 Circle;

        return (
          <div key={idx} className="flex-1 flex flex-col items-center relative">
            {/* Connector line (before circle) */}
            {idx > 0 && (
              <div className={`absolute start-0 top-4 h-0.5 w-1/2 ${
                steps[idx - 1]?.status === 'done' ? 'bg-emerald-400' : 'bg-slate-200'
              }`} />
            )}
            {/* Connector line (after circle) */}
            {!isLast && (
              <div className={`absolute end-0 top-4 h-0.5 w-1/2 ${lineClass}`} />
            )}

            {/* Circle */}
            <div className={`relative z-10 w-8 h-8 rounded-full border-2 flex items-center justify-center flex-shrink-0 ${circleClass}`}>
              <Icon size={14} strokeWidth={2.5} />
            </div>

            {/* Label */}
            <div className="mt-2 text-center px-1">
              <p className={`text-[11px] leading-tight ${labelClass}`}>
                {isAr ? step.labelAr : step.labelEn}
              </p>
              {(step.subAr || step.subEn) && (
                <p className="text-[10px] text-slate-400 mt-0.5 leading-tight">
                  <bdi>{isAr ? step.subAr : step.subEn}</bdi>
                </p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface BookingDetailClientProps {
  locale: string;
  bookingId: string;
}

type BookingData = Record<string, any>; // Firestore raw data – type-safe access via explicit casts below

interface SupplierPayment {
  id: string;
  supplierName: string;
  amountHalalas: number;
  method: string;
  reference?: string;
  createdAt: string | null;
  status: string;
  isRefund: string | null;
  originalPaymentId: string | null;
  voucherNumber: string | null;
}

function methodIcon(method: string) {
  if (method === 'bank_transfer') return <Building2 size={12} />;
  if (method === 'card')          return <CreditCard size={12} />;
  if (method === 'online')        return <Globe size={12} />;
  if (method === 'check')         return <FileCheck2 size={12} />;
  return <Banknote size={12} />;
}

function methodLabel(method: string, isAr: boolean) {
  const map: Record<string, { ar: string; en: string }> = {
    cash:          { ar: 'نقداً',        en: 'Cash' },
    bank_transfer: { ar: 'تحويل بنكي',  en: 'Bank Transfer' },
    card:          { ar: 'بطاقة',        en: 'Card' },
    online:        { ar: 'دفع إلكتروني', en: 'Online' },
    check:         { ar: 'شيك',          en: 'Cheque' },
  };
  const m = map[method];
  return m ? (isAr ? m.ar : m.en) : method;
}

export function BookingDetailClient(props: BookingDetailClientProps) {
  const { user } = useAuth();
  return <BookingDetailWorkspace key={JSON.stringify([user?.uid, user?.agencyId, user?.claims?.role, props.bookingId])} {...props} />;
}

type BookingRead = { booking: BookingData };
function BookingDetailWorkspace({ locale, bookingId }: BookingDetailClientProps) {
  const [tick, setTick] = useState(0);
  const read = useWorkspaceRead<BookingRead>(`/api/bookings/${bookingId}`, 'bookings', undefined, tick);
  return <ReadRecovery retained={!!read.data} error={read.error} pending={read.refreshing} retry={read.retry} isAr={locale === 'ar'}
    notFound={locale === 'ar' ? 'الحجز غير موجود' : 'Booking not found'}>
    {read.data ? <BookingDetailView locale={locale} bookingId={bookingId} data={read.data} setData={read.setData} tick={tick} setTick={setTick} />
      : !read.error ? <div className="flex justify-center py-24"><Spinner size="lg" /></div> : null}
  </ReadRecovery>;
}

function BookingDetailView({ locale, bookingId, data, setData, tick, setTick }: BookingDetailClientProps & {
  data: BookingRead; setData: Dispatch<SetStateAction<BookingRead | null>>; tick: number; setTick: Dispatch<SetStateAction<number>>;
}) {
  const booking = data.booking;
  const isAr = locale === 'ar';
  const { canWrite, canAccess, isLoading } = useSubscription();
  const canViewInvoices = !isLoading && canAccess('invoices');
  const canViewFinance = !isLoading && (canAccess('accounting') || canAccess('reports') || canAccess('supplier_payments'));
  const canViewSuppliers = !isLoading && (canAccess('suppliers') || canAccess('supplier_payments'));
  const canViewSupplierPayments = !isLoading && canAccess('supplier_payments');
  const setBooking = (update: SetStateAction<BookingData | null>) => setData(previous => {
    if (!previous) return previous;
    const next = typeof update === 'function' ? update(previous.booking) : update;
    return next ? { ...previous, booking: next } : null;
  });
  const [completionError, setCompletionError] = useState('');
  const [completing, setCompleting] = useState(false);
  const [voucherSummary, setVoucherSummary] = useState<{ payments: SupplierPayment[]; netPaidHalalas: number; total: number }>({ payments: [], netPaidHalalas: 0, total: 0 });
  const { payments: supplierPayments } = voucherSummary;
  const [showBookingCancel, setShowBookingCancel] = useState(false);

  const BackIcon = isAr ? ArrowRight : ArrowLeft;

  useEffect(() => {
    setVoucherSummary({ payments: [], netPaidHalalas: 0, total: 0 });
    if (!canViewSupplierPayments) return;
    let cancelled = false;

    async function loadSupplierPayments() {
      try {
        const data = await apiFetch<{ payments: SupplierPayment[]; netPaidHalalas: number; pagination: { total: number } }>(
          `/api/supplier-payments?bookingId=${bookingId}`,
        );
        if (!cancelled) setVoucherSummary({ ...data, total: data.pagination.total });
      } catch {
        // silently ignore — payments list is non-critical
      }
    }

    void loadSupplierPayments();
    return () => { cancelled = true; };
  }, [bookingId, tick, canViewSupplierPayments]);

  const customerName = isAr
    ? (booking.customerName?.ar ?? booking.customerName ?? '')
    : (booking.customerName?.en ?? booking.customerName?.ar ?? booking.customerName ?? '');

  const pricing = booking.pricing ?? {};
  const { totalHalalas: grandTotalHalalas, vatHalalas, sellingHalalas } = bookingSaleAmounts(booking);
  const money = (amount: number) => formatCurrency(amount, isAr ? 'ar-SA' : 'en-SA');
  const financialTotalHalalas = booking.invoiceTotalHalalas ?? grandTotalHalalas;
  const paidHalalas = booking.invoicePaidHalalas ?? booking.paidHalalas ?? booking.totalPaid ?? 0;
  const creditedHalalas = booking.invoiceCreditedHalalas ?? 0;
  const outstandingHalalas = collectibleBalance({
    totalHalalas: financialTotalHalalas,
    paidHalalas,
    creditedHalalas,
  });

  // Dates and passengers are stored inside the details JSONB
  const det = (booking.details ?? {}) as Record<string, unknown>;
  const rawTravelDate = (det['departureDate'] ?? det['travelDate'] ?? booking.travelDate) as string | undefined;
  const rawReturnDate = (det['returnDate']    ?? booking.returnDate)                       as string | undefined;
  const travelDate = rawTravelDate ? new Date(rawTravelDate) : null;
  const returnDate = rawReturnDate ? new Date(rawReturnDate) : null;

  const invoiceIds: string[] = booking.invoiceIds ?? [];
  const existingInvoiceId = invoiceIds[0];

  const isCompleted = booking.status === 'completed';
  const isCancelled = booking.status === 'cancelled';
  const wasRefunded = booking.status === 'refunded' || booking.invoiceStatus === 'refunded';
  const isPaid      = financialTotalHalalas > 0 && outstandingHalalas === 0;
  const isSettledWithCredit = isPaid && creditedHalalas > 0 && !isCancelled;
  const isPartial   = paidHalalas + creditedHalalas > 0 && !isPaid;
  const hasInvoice  = booking.hasInvoice ?? !!existingInvoiceId;
  const isClosed = isCancelled || booking.status === 'refunded';

  const progressSteps: Step[] = [
    {
      labelAr: booking.status === 'draft' ? 'مسودة' : 'تم الحجز',
      labelEn: booking.status === 'draft' ? 'Draft' : 'Booked',
      status:  'done',
      subAr:   booking.bookingNumber ?? undefined,
      subEn:   booking.bookingNumber ?? undefined,
    },
    ...(canViewInvoices && (!isClosed || hasInvoice) ? [
    {
      labelAr: 'إصدار فاتورة',
      labelEn: 'Invoiced',
      status:  hasInvoice ? 'done' : 'current',
    },
    ] as Step[] : []),
    ...(canViewInvoices && !isClosed ? [
    {
      labelAr: isSettledWithCredit ? 'تمت التسوية' : isPaid ? 'مدفوع بالكامل' : isPartial ? 'دفع جزئي' : 'الدفع',
      labelEn: isSettledWithCredit ? 'Settled'      : isPaid ? 'Fully Paid'    : isPartial ? 'Partial'   : 'Payment',
      status:  isPaid ? 'done' : isPartial ? 'partial' : hasInvoice ? 'current' : 'pending',
      subAr:   isPartial
        ? `${formatCurrency(paidHalalas + creditedHalalas, 'ar-SA')} / ${formatCurrency(financialTotalHalalas, 'ar-SA')}`
        : undefined,
      subEn:   isPartial
        ? `${formatCurrency(paidHalalas + creditedHalalas, 'en-SA')} / ${formatCurrency(financialTotalHalalas, 'en-SA')}`
        : undefined,
    },
    ] as Step[] : []),
    isClosed ? {
      labelAr: wasRefunded ? 'مسترد' : 'ملغى',
      labelEn: wasRefunded ? 'Refunded' : 'Cancelled',
      status: 'closed',
    } : {
      labelAr: 'مكتمل',
      labelEn: 'Completed',
      status:  isCompleted ? 'done' : isPaid ? 'current' : 'pending',
    },
  ];

  const serviceName = bookingServiceName(booking, isAr);
  const bookingAmounts = [
    [isAr ? 'سعر البيع قبل الضريبة' : 'Selling price before VAT', sellingHalalas],
    [isAr ? 'ضريبة القيمة المضافة' : 'VAT', vatHalalas],
    [isAr ? 'الإجمالي' : 'Total', grandTotalHalalas],
  ] as const;

  return (
    <div className="max-w-4xl mx-auto space-y-6 print:hidden">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex items-center gap-3">
          <Link
            href={`/${locale}/bookings`}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors"
          >
            <BackIcon size={18} />
          </Link>
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold text-slate-900 font-mono">
                <bdi dir="ltr">{booking.bookingNumber ?? booking.id}</bdi>
              </h1>
              <BookingStatusBadge status={booking.status} locale={locale} />
            </div>
            <p className="text-slate-500 text-sm mt-0.5">
              {serviceName} · {booking.pricing?.revenueModel === 'agent'
                ? (isAr ? 'نموذج وكيل' : 'Agent Model')
                : (isAr ? 'نموذج أصيل' : 'Principal Model')}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ms-auto">
          <Link href={`/${locale}/bookings/${encodeURIComponent(bookingId)}/print`}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
            <Printer size={14} />{isAr ? 'طباعة سند الحجز / PDF' : 'Print booking voucher / PDF'}
          </Link>
          {booking.status === 'confirmed' && canWrite('bookings') && <Button size="sm" variant="outline" disabled={completing} onClick={async () => {
            if (!window.confirm(isAr ? 'تأكيد تنفيذ جميع بنود الخدمة النشطة وتسليمها؟ هذا الإجراء مستقل عن الفاتورة والدفع.' : 'Confirm all active services have been delivered? This is independent of invoicing and payment.')) return;
            setCompleting(true);setCompletionError('');
            try { await apiFetch(`/api/bookings/${bookingId}`, {method:'PATCH',body:JSON.stringify({status:'completed'})});setBooking(current => current ? {...current,status:'completed'} : current);setTick(v=>v+1); }
            catch { setCompletionError(isAr ? 'تعذر إتمام الخدمة. أعد تحميل الحجز وحاول مجددًا.' : 'Unable to complete service. Reload and retry.'); }
            finally { setCompleting(false); }
          }}>{isAr ? 'إتمام تقديم الخدمة' : 'Complete service delivery'}</Button>}
          {completionError && <p role="alert" className="text-sm text-red-700">{completionError}</p>}
          {!hasInvoice && ['draft', 'confirmed'].includes(booking.status) && (
            <Button type="button" variant="outline" size="sm" onClick={() => setShowBookingCancel(true)}>
              {isAr ? 'إلغاء الحجز' : 'Cancel booking'}
            </Button>
          )}
          {canViewInvoices && existingInvoiceId && (
            <Link href={`/${locale}/invoices/${existingInvoiceId}`}>
              <Button variant="outline" size="sm">
                <FileText size={14} />
                {isAr ? 'عرض الفاتورة' : 'View Invoice'}
              </Button>
            </Link>
          )}
        </div>
      </div>
      {hasInvoice && !isCancelled && (
        <p className="text-xs text-slate-600">
          {canViewInvoices
            ? (isAr ? 'لإلغاء حجز مفوتر، افتح الفاتورة لإصدار إشعار دائن أو معالجة الاسترداد.'
              : 'To cancel an invoiced booking, open the invoice to issue a credit note or process a refund.')
            : (isAr ? 'يتطلب إلغاء هذا الحجز مراجعة المسؤول المالي.' : 'Cancellation requires review by the finance team.')}
        </p>
      )}
      {showBookingCancel && (
        <BookingCancellationDialog isAr={isAr} onClose={() => setShowBookingCancel(false)} onConfirm={async cancellationReason => {
          try {
            await apiFetch(`/api/bookings/${bookingId}`, { method: 'PATCH', body: JSON.stringify({ status: 'cancelled', cancellationReason }) });
            setBooking(current => current ? { ...current, status: 'cancelled' } : current);
          } catch (error) {
            if (!(error instanceof ApiError) || error.code !== 'BOOKING_INVOICED') throw error;
            // Another tab may have issued the invoice after this page loaded.
            setBooking(current => current ? { ...current, hasInvoice: true } : current);
            setShowBookingCancel(false);
            setTick(value => value + 1);
          }
        }} />
      )}

      {/* ── Progress stepper ─────────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-surface-border shadow-sm px-6 py-5">
        <div className="flex items-center justify-between mb-4">
          <p className="text-xs font-bold text-slate-500 uppercase tracking-wider">
            {isAr ? 'مراحل الحجز' : 'Booking Progress'}
          </p>
          {isCompleted && (
            <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full border border-emerald-200">
              <BadgeCheck size={12} />
              {isAr ? 'مكتمل' : 'Completed'}
            </span>
          )}
        </div>
        <BookingProgressStepper steps={progressSteps} isAr={isAr} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main info */}
        <div className="lg:col-span-2 space-y-5">
          {/* Customer */}
          <Card>
            <CardHeader>
              <CardTitle>
                <div className="flex items-center gap-2">
                  <User size={16} className="text-brand-600" />
                  {isAr ? 'بيانات العميل' : 'Customer Details'}
                </div>
              </CardTitle>
            </CardHeader>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-slate-500 text-xs mb-1">{isAr ? 'الاسم' : 'Name'}</p>
                <p className="font-medium text-slate-900">{customerName}</p>
              </div>
              <div>
                <p className="text-slate-500 text-xs mb-1">{isAr ? 'الهاتف' : 'Phone'}</p>
                <p className="font-medium text-slate-900 font-mono" dir="rtl">{booking.customerPhone ?? '—'}</p>
              </div>
            </div>
          </Card>

          {/* Trip details */}
          {(travelDate || returnDate || (canViewSuppliers && booking.supplierName?.trim())) && <Card>
            <CardHeader>
              <CardTitle>
                <div className="flex items-center gap-2">
                  <MapPin size={16} className="text-brand-600" />
                  {isAr ? 'تفاصيل الرحلة' : 'Trip Details'}
                </div>
              </CardTitle>
            </CardHeader>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              {canViewSuppliers && booking.supplierName && (
                <div>
                  <p className="text-slate-500 text-xs mb-1">{isAr ? 'المورد' : 'Supplier'}</p>
                  <p className="font-medium text-slate-900">{booking.supplierName}</p>
                  {booking.supplierRef && (
                    <p className="text-xs text-slate-400 mt-0.5 font-mono">{booking.supplierRef}</p>
                  )}
                </div>
              )}
              {travelDate && (
                <div>
                  <p className="text-slate-500 text-xs mb-1">{isAr ? 'تاريخ المغادرة' : 'Departure'}</p>
                  <p className="font-medium text-slate-900">
                    {formatDate(travelDate, isAr ? 'ar-SA' : 'en-SA')}
                  </p>
                </div>
              )}
              {returnDate && (
                <div>
                  <p className="text-slate-500 text-xs mb-1">{isAr ? 'تاريخ العودة' : 'Return'}</p>
                  <p className="font-medium text-slate-900">
                    {formatDate(returnDate, isAr ? 'ar-SA' : 'en-SA')}
                  </p>
                </div>
              )}
            </div>
          </Card>}

          {/* Service Lines — per-line breakdown with operational statuses */}
          <BookingLinesSection key={`${bookingId}:${booking.status}`}
            customTypeName={booking.customTypeName}
            bookingId={bookingId}
            locale={locale}
            isCancelled={booking.status === 'cancelled'}
            hasInvoice={hasInvoice}
            onChanged={() => setTick(value => value + 1)}
          />

          {/* Passengers — structured, editable records */}
          <BookingPassengersSection
            bookingId={bookingId}
            locale={locale}
            isCancelled={booking.status === 'cancelled'}
          />

          {/* Payment Plan — installment schedule */}
          <SectionAccess feature="invoices" fallback={null}><BookingPaymentPlanSection
            bookingId={bookingId}
            bookingNumber={booking.bookingNumber ?? ''}
            hasInvoice={hasInvoice}
            locale={locale}
            isCancelled={booking.status === 'cancelled'}
            totalHalalas={financialTotalHalalas}
            paidHalalas={paidHalalas}
            outstandingHalalas={outstandingHalalas}
          /></SectionAccess>

          {/* Customer Messages — outbound communication log */}
          <SectionAccess feature="invoices" fallback={null}><BookingMessagesSection
            bookingId={bookingId}
            bookingNumber={booking.bookingNumber ?? ''}
            customerNameAr={booking.customerName?.ar ?? booking.customerName ?? ''}
            customerPhone={booking.customerPhone ?? null}
            totalHalalas={grandTotalHalalas}
            paidHalalas={paidHalalas}
            creditedHalalas={creditedHalalas}
            locale={locale}
            isCancelled={booking.status === 'cancelled'}
          /></SectionAccess>

          {/* Documents & Attachments */}
          <DocumentsSection
            entityType="booking"
            entityId={bookingId}
            locale={locale}
            readOnly={booking.status === 'cancelled'}
          />

          {booking.notes && (
            <Card>
              <CardHeader>
                <CardTitle>{isAr ? 'ملاحظات' : 'Notes'}</CardTitle>
              </CardHeader>
              <p className="text-sm text-slate-600">{booking.notes}</p>
            </Card>
          )}

          {/* Supplier Payments */}
          {canViewSupplierPayments && supplierPayments.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <TrendingDown size={16} className="text-red-500" />
                      {isAr
                        ? `سندات الصرف (${voucherSummary.total})`
                        : `Payment Vouchers (${voucherSummary.total})`}
                    </div>
                    <span className="text-sm font-black font-mono text-red-700 tabular-nums">
                      {isAr ? 'صافي الصرف ' : 'Net disbursement '}
                      {formatCurrency(voucherSummary.netPaidHalalas, isAr ? 'ar-SA' : 'en-SA')}
                    </span>
                  </div>
                </CardTitle>
              </CardHeader>
              <div className="space-y-2">
                {supplierPayments.map(sp => {
                  const isRefund = sp.isRefund === 'true' || !!sp.originalPaymentId || sp.status === 'reversal';
                  const label = isRefund ? { ar: 'استرداد', en: 'Refund' }
                    : sp.status === 'reversed' ? { ar: 'سند معكوس', en: 'Reversed voucher' }
                    : sp.status === 'cancelled' ? { ar: 'ملغى', en: 'Cancelled' }
                    : sp.status !== 'completed' ? { ar: 'غير مرحّل', en: 'Unposted' } : null;
                  const date = sp.createdAt ? new Date(sp.createdAt) : null;
                  return (
                    <div
                      key={sp.id}
                      className="flex items-center gap-3 p-3 rounded-lg bg-red-50 border border-red-100"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-slate-900 truncate">{sp.supplierName}</p>
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="inline-flex items-center gap-1 text-xs text-slate-500 bg-white px-2 py-0.5 rounded-full border border-slate-200">
                            {methodIcon(sp.method)}
                            {methodLabel(sp.method, isAr)}
                          </span>
                          <span className="text-xs text-slate-500">
                            {sp.voucherNumber} {label && (isAr ? label.ar : label.en)}
                          </span>
                          {date && (
                            <span className="text-xs text-slate-400">
                              {formatDate(date, isAr ? 'ar-SA' : 'en-SA')}
                            </span>
                          )}
                          {sp.reference && (
                            <span className="text-xs text-slate-400 font-mono truncate">{sp.reference}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="text-sm font-bold font-mono tabular-nums text-red-600">
                          {formatCurrency((isRefund ? -1 : 1) * Math.abs(sp.amountHalalas), isAr ? 'ar-SA' : 'en-SA')}
                        </span>
                        <Link
                          href={`/${locale}/supplier-payments/${sp.id}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-brand-600 hover:bg-white transition-colors"
                          title={isAr ? 'عرض السند' : 'View Voucher'}
                        >
                          <ArrowUpRight size={14} />
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
        </div>

        {/* Sidebar: Financial summary */}
        <div className="space-y-5">
          <Card className="border-brand-200">
            <CardHeader>
              <CardTitle>
                <div className="flex items-center gap-2">
                  <Receipt size={16} className="text-brand-600" />
                  {isAr ? 'الملخص المالي' : 'Financial Summary'}
                </div>
              </CardTitle>
            </CardHeader>
            <div className="space-y-2.5 text-sm">
              {[
                ...(canViewFinance ? [
                  { label: isAr ? 'سعر التكلفة' : 'Cost Price', value: formatCurrency(pricing.totalCost ?? 0, isAr ? 'ar-SA' : 'en-SA') },
                  { label: isAr ? 'رسوم الخدمة' : 'Service Fee', value: formatCurrency(pricing.serviceFee ?? 0, isAr ? 'ar-SA' : 'en-SA') },
                ] : []),
                ...bookingAmounts.slice(0, 2).map(([label, amount]) => ({ label, value: money(amount) })),
              ].map(row => (
                <div key={row.label} className="flex justify-between text-slate-600">
                  <span>{row.label}</span>
                  <span>{row.value}</span>
                </div>
              ))}
              <div className="border-t border-surface-border pt-2.5 flex justify-between font-bold text-slate-900">
                <span>{isAr ? 'الإجمالي' : 'Total'}</span>
                <span className="text-brand-700">
                  {formatCurrency(grandTotalHalalas, isAr ? 'ar-SA' : 'en-SA')}
                </span>
              </div>
              {canViewInvoices && (
              <div className="flex justify-between text-emerald-600 font-medium">
                <span>{isAr ? 'المدفوع' : 'Paid'}</span>
                <span>{formatCurrency(paidHalalas, isAr ? 'ar-SA' : 'en-SA')}</span>
              </div>
              )}
              {creditedHalalas > 0 && (
                <div className="flex justify-between text-purple-700 font-medium">
                  <span>{isAr ? 'الإشعارات الدائنة' : 'Credit Notes'}</span>
                  <span>{formatCurrency(creditedHalalas, isAr ? 'ar-SA' : 'en-SA')}</span>
                </div>
              )}
              {canViewInvoices && isCancelled && (
                <div className="flex justify-between text-purple-700 font-semibold">
                  <span>{isAr ? 'الحالة المالية' : 'Financial Status'}</span>
                  <span>{wasRefunded ? (isAr ? 'مسترد وملغى' : 'Refunded & Cancelled') : (isAr ? 'ملغى' : 'Cancelled')}</span>
                </div>
              )}
              {canViewInvoices && !isCancelled && outstandingHalalas > 0 && (
                <div className="flex justify-between text-red-600 font-medium">
                  <span>{isAr ? 'المتبقي' : 'Due'}</span>
                  <span>{formatCurrency(outstandingHalalas, isAr ? 'ar-SA' : 'en-SA')}</span>
                </div>
              )}
            </div>
            <SectionAccess feature="invoices" fallback={null}><BookingActions
              bookingId={booking.id}
              agencyId={booking.agencyId ?? ''}
              bookingStatus={booking.status}
              existingInvoiceId={existingInvoiceId}
              grandTotalHalalas={financialTotalHalalas}
              paidHalalas={paidHalalas}
              creditedHalalas={creditedHalalas}
              onInvoiceCreated={(invoiceId, invoiceNumber) => {
                setShowBookingCancel(false);
                setBooking(current => current?.id === bookingId ? {
                  ...current, hasInvoice: true, invoiceNumber,
                  invoiceIds: [invoiceId, ...(current.invoiceIds ?? []).filter((id: string) => id !== invoiceId)],
                } : current);
              }}
              onPaidChange={(newPaid) => {
                setBooking((current) => current ? { ...current, paidHalalas: newPaid, invoicePaidHalalas: newPaid } : current);
              }}
            /></SectionAccess>
          </Card>

          {/* Timeline */}
          <Card>
            <CardHeader>
              <CardTitle>{isAr ? 'السجل الزمني' : 'Timeline'}</CardTitle>
            </CardHeader>
            <div className="space-y-3">
              <div className="flex items-start gap-3">
                <div className="w-2.5 h-2.5 rounded-full mt-1 flex-shrink-0 bg-slate-400" />
                <div>
                  <p className="text-sm font-medium text-slate-700">{isAr ? 'تم الإنشاء' : 'Created'}</p>
                  <p className="text-xs text-slate-400">
                    {booking.createdAt
                      ? formatDate(new Date(booking.createdAt as string), isAr ? 'ar-SA' : 'en-SA')
                      : '—'}
                  </p>
                </div>
              </div>
              {(booking.confirmedAt || booking.status === 'confirmed') && (
                <div className="flex items-start gap-3">
                  <div className="w-2.5 h-2.5 rounded-full mt-1 flex-shrink-0 bg-emerald-500" />
                  <div>
                    <p className="text-sm font-medium text-slate-700">{isAr ? 'تم التأكيد' : 'Confirmed'}</p>
                    <p className="text-xs text-slate-400">
                      {booking.confirmedAt
                        ? formatDate(new Date(booking.confirmedAt as string), isAr ? 'ar-SA' : 'en-SA')
                        : (isAr ? 'عند الإنشاء' : 'At creation')}
                    </p>
                  </div>
                </div>
              )}
              {canViewInvoices && existingInvoiceId && (
                <div className="flex items-start gap-3">
                  <div className="w-2.5 h-2.5 rounded-full mt-1 flex-shrink-0 bg-brand-500" />
                  <div>
                    <p className="text-sm font-medium text-slate-700">
                      {isAr ? 'تم إصدار الفاتورة' : 'Invoice Issued'}
                    </p>
                  </div>
                </div>
              )}
              {isClosed && (
                <div className="flex items-start gap-3">
                  <div className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full bg-rose-500" />
                  <p className="text-sm font-medium text-slate-700">
                    {wasRefunded ? (isAr ? 'تم الاسترداد' : 'Refunded') : (isAr ? 'تم إلغاء الحجز' : 'Booking cancelled')}
                  </p>
                </div>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
