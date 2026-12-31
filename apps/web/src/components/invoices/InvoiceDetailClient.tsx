'use client';

import { useState, useEffect, type Dispatch, type SetStateAction } from 'react';
import Link from 'next/link';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { buyerAddressText, type BuyerAddress } from '@/lib/buyer-address';
import { Button } from '@/components/ui/Button';
import { apiFetch } from '@/lib/api-client';
import { useWorkspaceRead } from '@/hooks/useWorkspaceRead';
import { ReadRecovery } from '@/components/ui/ReadRecovery';
import { InvoiceStatusBadge } from '@/components/ui/StatusBadge';
import { Spinner } from '@/components/ui/Spinner';
import { formatCurrency, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import {
  ArrowRight, ArrowLeft, Printer, Building2, User,
  CalendarDays, Receipt, CheckCircle2,
  FileX, AlertTriangle,
} from 'lucide-react';
import { ProcessPaymentModal } from '@/components/bookings/ProcessPaymentModal';
import { InvoiceSupplier } from '@/components/invoices/InvoiceSupplier';
import { RefundCustomerCreditModal } from '@/components/invoices/RefundCustomerCreditModal';
import { invoiceOutstanding, invoiceSettlementStatus, isCreditNote as isCreditNoteDocument, refundableCustomerCredit, vatCategoryLabel } from '@/lib/invoice-presentation';
import { ROLES_MANAGER_UP } from '@/lib/user-permissions';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { useAuth } from '@masarat/firebase';
import { BookingPaymentPlanSection } from '@/components/bookings/BookingPaymentPlanSection';

// ─── Types ────────────────────────────────────────────────────────────────────

type ZatcaStatus = 'pending' | 'reported' | 'cleared' | 'warning' | 'failed';

interface InvoiceLine {
  description:      string;
  descriptionEn?:   string | null;
  quantity:         number;
  unitPriceHalalas: number;
  unitDiscountHalalas?: number;
  vatHalalas:       number;
  totalHalalas:     number;
  vatCategory?:     string;
}

// Postgres-backed invoice (flat fields from the invoices table)
interface FirestoreInvoice {
  id: string;
  agencyId: string;
  bookingId: string | null;
  bookingNumber?: string | null;
  originalInvoiceId?: string | null;
  originalInvoiceNumber?: string | null;
  notes?: string | null;
  type: string;
  invoiceNumber: string;
  status: string;
  // Postgres uses status for payment status; no separate paymentStatus field
  paymentStatus?: string;
  paidHalalas: number;
  creditedHalalas: number;
  cancelledHalalas?: number;
  subtotalHalalas: number;
  vatHalalas: number;
  totalHalalas: number;
  // flat buyer fields
  buyerNameAr?: string;
  buyerNameEn?: string;
  buyerPhone?: string;
  buyerNationalId?: string;
  buyerVatNumber?: string | null;
  buyerAddress?: BuyerAddress | null;
  // flat seller fields
  sellerNameAr?: string;
  sellerNameEn?: string;
  sellerVatNumber?: string;
  sellerCrNumber?: string;
  sellerAddress?: string;
  // items as JSON
  items?: InvoiceLine[] | null;
  // dates as ISO strings
  issueDate?: string;
  dueDate?: string | null;
  createdAt?: string;
  zatcaUuid?: string;
  zatcaHash?: string | null;
  zatcaQr?: string | null;
  zatcaStatus?: string | null;
  isEInvoice?: boolean;
}

// ─── ZATCA status styling ──────────────────────────────────────────────────────

const ZATCA_STYLE: Record<ZatcaStatus, { bg: string; dot: string; ar: string; en: string }> = {
  pending:  { bg: 'bg-sky-50 text-sky-700 ring-sky-200',              dot: 'bg-sky-400',     ar: 'جارٍ الإرسال',          en: 'Submitting' },
  reported: { bg: 'bg-emerald-50 text-emerald-700 ring-emerald-200',  dot: 'bg-emerald-500', ar: 'تم الإبلاغ',            en: 'Reported' },
  cleared:  { bg: 'bg-emerald-50 text-emerald-700 ring-emerald-200',  dot: 'bg-emerald-500', ar: 'تم الاعتماد',            en: 'Cleared' },
  warning:  { bg: 'bg-amber-50 text-amber-700 ring-amber-200',        dot: 'bg-amber-400',   ar: 'تم الإرسال مع ملاحظات', en: 'Submitted with warnings' },
  failed:   { bg: 'bg-red-50 text-red-700 ring-red-200',              dot: 'bg-red-500',     ar: 'تعذر الإرسال',          en: 'Submission failed' },
};

// ─── Component ────────────────────────────────────────────────────────────────

interface InvoiceDetailClientProps {
  locale: string;
  invoiceId: string;
}

export function InvoiceDetailClient(props: InvoiceDetailClientProps) {
  const { user } = useAuth();
  return <InvoiceDetailWorkspace key={JSON.stringify([user?.uid, user?.agencyId, user?.claims?.role, props.invoiceId])} {...props} />;
}

type InvoiceRead = { invoice: FirestoreInvoice; zatcaConfiguredEnvironment: string | null };

function InvoiceDetailWorkspace({ locale, invoiceId }: InvoiceDetailClientProps) {
  const [planRefresh, setPlanRefresh] = useState(0);
  const read = useWorkspaceRead<InvoiceRead>(`/api/invoices/${invoiceId}`, 'invoices', 'finance', planRefresh);
  return <ReadRecovery retained={!!read.data} error={read.error} pending={read.refreshing} retry={read.retry} isAr={locale === 'ar'}
    notFound={locale === 'ar' ? 'الفاتورة غير موجودة' : 'Invoice not found'}>
    {read.data ? <InvoiceDetailView locale={locale} invoiceId={invoiceId} data={read.data} setData={read.setData}
      refreshPlan={() => setPlanRefresh(value => value + 1)} /> : !read.error ? <div className="flex justify-center py-24"><Spinner size="lg" /></div> : null}
  </ReadRecovery>;
}

function InvoiceDetailView({ locale, invoiceId, data, setData, refreshPlan }: InvoiceDetailClientProps & {
  data: InvoiceRead; setData: Dispatch<SetStateAction<InvoiceRead | null>>; refreshPlan: () => void;
}) {
  const invoice = data.invoice;
  const isAr = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const { user } = useAuth();
  const { canAccess } = useSubscription();
  const canReadBookings = canAccess('bookings');
  const [submittingZatca, setSubmittingZatca] = useState(false);
  const [zatcaFeedback, setZatcaFeedback] = useState('');
  async function sendZatca() {
    if (submittingZatca) return;
    setSubmittingZatca(true);
    setZatcaFeedback('');
    try {
      const response = await apiFetch<{ status: string; code: string | null; environment: string }>(
        `/api/invoices/${invoiceId}/zatca`, { method: 'POST' },
      );
      const messages: Record<string, [string, string]> = {
        onboarding_required: ['يلزم إكمال ربط الوكالة وتأهيلها في بيئة ZATCA المحددة.', 'Complete onboarding in the configured ZATCA environment.'],
        environment_mismatch: ['بيئة إصدار الفاتورة تختلف عن البيئة المحددة أو لم تُسجّل.', 'The invoice submission environment is different or unavailable.'],
        vat_mismatch: ['الرقم الضريبي للفاتورة يختلف عن رقم شهادة البيئة.', 'The invoice VAT number differs from the environment certificate.'],
        production_disabled: ['الإرسال الإنتاجي غير متاح في المعاينة.', 'Production submission is unavailable in preview.'],
        credentials_missing: ['بيانات الاعتماد المطلوبة للإرسال غير مكتملة.', 'Submission credentials are missing.'],
        buyer_address_missing: ['عنوان المشتري المطلوب لفاتورة المنشأة غير مكتمل.', 'The business buyer address is incomplete.'],
        pending: ['الإرسال قيد المعالجة.', 'Submission is in progress.'],
        already_submitted: ['سبق إرسال الفاتورة.', 'This invoice was already submitted.'],
        not_eligible: ['الفاتورة غير مؤهلة للإرسال الإلكتروني.', 'This invoice is not eligible for electronic submission.'],
        cleared: ['قُبلت الفاتورة للتخليص.', 'Invoice cleared.'],
        reported: ['قُبل الإبلاغ عن الفاتورة.', 'Invoice reported.'],
        warning: ['قُبلت الفاتورة مع تنبيهات.', 'Invoice accepted with warnings.'],
        failed: ['تعذّر إرسال الفاتورة. راجع حالة الربط ونتيجة التحقق.', 'Submission failed. Check the connection and validation result.'],
      };
      setZatcaFeedback((messages[response.code ?? response.status] ?? messages.failed!)[isAr ? 0 : 1]);
      setZatcaEnvironment(response.environment);
      if (['cleared', 'reported', 'warning', 'failed'].includes(response.status)) {
        setInvoice(previous => previous && { ...previous, zatcaStatus: response.status });
      }
    } catch (err) {
      setZatcaFeedback(err instanceof Error ? err.message : (isAr ? 'تعذّر الإرسال.' : 'Submission failed.'));
    } finally { setSubmittingZatca(false); }
  }

  const [zatcaEnvironment, setZatcaEnvironment] = useState<string | null>(data.zatcaConfiguredEnvironment);
  const setInvoice = (update: SetStateAction<FirestoreInvoice | null>) => setData(previous => {
    if (!previous) return previous;
    const next = typeof update === 'function' ? update(previous.invoice) : update;
    return next ? { ...previous, invoice: next } : null;
  });
  const isVatRegistered = invoice?.isEInvoice === true || (invoice?.vatHalalas ?? 0) > 0;
  const qrSource = invoice?.zatcaQr || invoice?.zatcaHash;
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [resolvedBookingNumber, setResolvedBookingNumber] = useState<string | null>(null);
  const [showPayment,    setShowPayment]    = useState(false);
  const [showCreditRefund, setShowCreditRefund] = useState(false);
  const [refundVoucher, setRefundVoucher] = useState('');
  const [showCreditNote, setShowCreditNote] = useState(false);
  const [creditNoteKey, setCreditNoteKey] = useState('');
  const [creditNoteAmount, setCreditNoteAmount] = useState('');
  const [creditNoteErr,  setCreditNoteErr]  = useState('');
  const [creditNoteBusy, setCreditNoteBusy] = useState(false);
  const [showCancel,     setShowCancel]     = useState(false);
  const [cancelErr,      setCancelErr]      = useState('');
  const [cancelBusy,     setCancelBusy]     = useState(false);

  const BackIcon = isAr ? ArrowRight : ArrowLeft;

  useEffect(() => { setZatcaEnvironment(data.zatcaConfiguredEnvironment ?? null); }, [data.zatcaConfiguredEnvironment]);
  useEffect(() => {
    if (!qrSource) { setQrDataUrl(''); return; }
    let cancelled = false;
    const controller = new AbortController();
    if (qrSource) {
      void apiFetch<{ dataUrl: string }>(`/api/invoices/${invoiceId}/qr`, { signal: controller.signal })
        .then(qr => { if (!cancelled) setQrDataUrl(qr.dataUrl); }).catch(() => {});
    }
    return () => { cancelled = true; controller.abort(); };
  }, [invoiceId, qrSource]);
  // Optional booking lookup must not control the lifecycle of the invoice/form.
  useEffect(() => {
    setResolvedBookingNumber(invoice?.bookingNumber ?? null);
    if (!invoice?.bookingId || invoice.bookingNumber || !canReadBookings) return;
    const controller = new AbortController();
    void apiFetch<{ booking: { bookingNumber?: string } }>(`/api/bookings/${invoice.bookingId}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResolvedBookingNumber(data.booking.bookingNumber ?? null); }).catch(() => {});
    return () => controller.abort();
  }, [invoice?.bookingId, invoice?.bookingNumber, canReadBookings]);

  // ── Extract data ──────────────────────────────────────────────────────────

  const isCreditNote = isCreditNoteDocument(invoice);
  const zatcaStatus = invoice.zatcaStatus as ZatcaStatus | undefined;
  const zStyle = zatcaStatus ? ZATCA_STYLE[zatcaStatus] : undefined;
  const issueDate = invoice.issueDate ? new Date(invoice.issueDate) : (invoice.createdAt ? new Date(invoice.createdAt) : new Date());
  const dueDate = invoice.dueDate ? new Date(invoice.dueDate) : null;

  const customerName = isAr
    ? (invoice.buyerNameAr ?? invoice.buyerNameEn ?? '—')
    : (invoice.buyerNameEn ?? invoice.buyerNameAr ?? '—');

  const sellerNameAr = invoice.sellerNameAr ?? '';
  const sellerNameEn = invoice.sellerNameEn ?? '';

  const grandTotal = invoice.totalHalalas ?? 0;
  const amountDue = invoiceOutstanding(invoice);
  const amountPaid = invoice.paidHalalas ?? 0;
  const creditedTotal = invoice.creditedHalalas ?? 0;
  const creditNoteLimit = Math.max(0, grandTotal - Math.max(creditedTotal, invoice.cancelledHalalas ?? 0));
  const refundableCredit = refundableCustomerCredit(invoice);
  const canIssueCreditNote = ROLES_MANAGER_UP.some(role => role === user?.claims?.role);
  const canRefund = ['owner', 'admin', 'manager', 'accountant'].includes(user?.claims.role ?? '');
  const subtotalExclVat = invoice.subtotalHalalas ?? Math.round(grandTotal / 1.15);
  const totalVat = invoice.vatHalalas ?? (grandTotal - subtotalExclVat);
  const settlementStatus = invoiceSettlementStatus(invoice);

  // ── Line items: use stored items or create synthetic line ─────────────────
  const lines: InvoiceLine[] = (invoice.items && invoice.items.length > 0)
    ? invoice.items as InvoiceLine[]
    : [
        {
          description:      isAr ? 'خدمة سفر' : 'Travel Service',
          descriptionEn:    'Travel Service',
          quantity:         1,
          unitPriceHalalas: subtotalExclVat,
          vatHalalas:       totalVat,
          totalHalalas:     grandTotal,
        },
      ];

  return (
    <div className="max-w-4xl mx-auto space-y-6">

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <Link
            href={`/${locale}/invoices`}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors flex-shrink-0"
          >
            <BackIcon size={18} />
          </Link>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-900 font-mono truncate">
              {invoice.invoiceNumber}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              {isCreditNote ? <span>{isAr ? 'إشعار دائن' : 'Credit note'}</span> : invoice.bookingId ? (canReadBookings ? <Link href={`/${locale}/bookings/${invoice.bookingId}`} className="hover:text-brand-600 hover:underline font-mono"><bdi>{resolvedBookingNumber || (isAr ? 'حجز مرتبط' : 'Linked booking')}</bdi></Link> : <bdi className="font-mono text-sm">{resolvedBookingNumber || (isAr ? 'حجز مرتبط' : 'Linked booking')}</bdi>) : <span>{isAr?'فاتورة مستقلة':'Standalone invoice'}</span>}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {/* Cancel Invoice — only for unpaid invoices */}
          {invoice.status === 'issued' && !isCreditNote && invoice.paidHalalas === 0 && (
            <button
              onClick={() => setShowCancel(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-orange-200
                         text-sm font-medium text-orange-600 hover:bg-orange-50 transition-colors"
            >
              <AlertTriangle size={15} />
              {isAr ? 'إلغاء الفاتورة' : 'Cancel Invoice'}
            </button>
          )}
          {canIssueCreditNote && ['380', '388'].includes(invoice.type) && ['issued', 'partial', 'paid', 'overdue'].includes(invoice.status)
            && creditNoteLimit > 0 && (
            <button
              onClick={() => {
                setCreditNoteKey(crypto.randomUUID());
                setCreditNoteAmount((creditNoteLimit / 100).toFixed(2));
                setShowCreditNote(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-200
                         text-sm font-medium text-red-600 hover:bg-red-50 transition-colors"
            >
              <FileX size={15} />
              {isAr ? 'إشعار دائن' : 'Credit Note'}
            </button>
          )}
          <Link
            href={`/${locale}/invoices/${invoiceId}/print`}
            target="_blank"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200
                       text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors"
          >
            <Printer size={15} />
            {isAr ? 'طباعة / PDF' : 'Print / PDF'}
          </Link>
        </div>
      </div>
      {!!invoice.bookingId && !isCreditNote && <InvoiceSupplier key={invoice.id} invoiceId={invoiceId} locale={locale} />}


      {isCreditNote && <Card>
        <h2 className="font-bold text-slate-900">{isAr ? 'بيانات الإشعار الدائن' : 'Credit note details'}</h2>
        <dl className="mt-3 space-y-3 text-sm">
          <div><dt className="font-semibold text-slate-600">{isAr ? 'الفاتورة الأصلية' : 'Original invoice'}</dt><dd className="mt-1">{invoice.originalInvoiceNumber && invoice.originalInvoiceId ? <Link href={`/${locale}/invoices/${encodeURIComponent(invoice.originalInvoiceId)}`} className="font-mono text-brand-700 underline"><bdi>{invoice.originalInvoiceNumber}</bdi></Link> : (isAr ? 'لا يوجد مرجع فاتورة أصلية مسجل' : 'No original invoice reference is recorded')}</dd></div>
          <div><dt className="font-semibold text-slate-600">{isAr ? 'سبب الإصدار' : 'Reason for issue'}</dt><dd className="mt-1 whitespace-pre-wrap break-words">{invoice.notes || (isAr ? 'لم يُسجل سبب إصدار' : 'No issue reason was recorded')}</dd></div>
        </dl>
        <p className="mt-3 text-sm text-slate-600">{isAr ? 'إشعار تخفيض على الفاتورة الأصلية؛ لا يمثل تحصيلًا نقديًا أو مطالبة بالدفع.' : 'A reduction of the original invoice, not a cash collection or payment demand.'}</p>
      </Card>}
      {/* ── Invoice meta card ────────────────────────────────────────────────── */}
      <Card>
        <div className="flex flex-col sm:flex-row sm:items-start gap-6">
          <div className="flex-1 space-y-4">
            {/* Number + status badges */}
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-lg font-bold text-slate-900">{invoice.invoiceNumber}</span>
              {!isCreditNote && <InvoiceStatusBadge
                status={(!isCreditNote && settlementStatus === 'settled') ? 'settled' : (invoice.paymentStatus ?? invoice.status)}
                locale={locale}
              />}
              {isCreditNote && (
                <span className="text-[11px] bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full font-semibold">
                  {isAr ? 'إشعار دائن' : 'Credit Note'}
                </span>
              )}
              {/* Only show a real submission state; never imply a pending integration. */}
              {isVatRegistered && zStyle && (
                <span className={cn(
                  'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium ring-1 ring-inset',
                  zStyle.bg,
                )}>
                  <span className={cn('w-1.5 h-1.5 rounded-full', zStyle.dot)} />
                  {isAr ? 'الفوترة الإلكترونية:' : 'ZATCA:'} {isAr ? zStyle.ar : zStyle.en}
                </span>
              )}
              {invoice.isEInvoice && !zStyle && (
                <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-700">
                  {isAr ? 'حالة إرسال الفاتورة غير مسجّلة' : 'Submission status not recorded'}
                </span>
              )}
            </div>
            {invoice.isEInvoice && (zatcaEnvironment === 'simulation' || zatcaEnvironment === 'production') && (
              <p className="text-xs text-slate-600">
                {isAr ? 'بيئة هيئة الزكاة والضريبة والجمارك المهيأة حاليًا ' : 'Configured ZATCA environment '}
                <strong>{zatcaEnvironment === 'simulation' ? (isAr ? 'محاكاة' : 'Simulation') : (isAr ? 'إنتاج' : 'Production')}</strong>
              </p>
            )}
            {invoice.isEInvoice && !['cleared', 'reported', 'warning'].includes(invoice.zatcaStatus ?? '') && (
              <div className="space-y-2">
                <Button type="button" variant="outline" size="sm" loading={submittingZatca}
                  disabled={['draft', 'cancelled'].includes(invoice.status)} onClick={() => void sendZatca()}>
                  {zatcaEnvironment === 'simulation'
                    ? (isAr ? 'إرسال إلى محاكاة ZATCA' : 'Send to ZATCA simulation')
                    : (isAr ? 'إرسال إلى ZATCA' : 'Send to ZATCA')}
                </Button>
                {zatcaFeedback && <p role="status" className="text-sm text-slate-700">{zatcaFeedback}</p>}
              </div>
            )}
            {invoice.isEInvoice && invoice.zatcaUuid && (
              <p className="break-all text-xs text-slate-600">
                {isAr ? 'المعرّف الضريبي للفاتورة (UUID)' : 'Tax invoice UUID'} <bdi>{invoice.zatcaUuid}</bdi>
              </p>
            )}

            {/* Dates */}
            <div className="grid grid-cols-2 gap-x-8 gap-y-3">
              <div className="flex items-start gap-2">
                <CalendarDays size={15} className="text-slate-400 mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-xs text-slate-400">{isAr ? 'تاريخ الإصدار' : 'Issue Date'}</p>
                  <p className="text-sm text-slate-700 font-medium">{formatDate(issueDate, fmtLocale)}</p>
                </div>
              </div>
              {dueDate && (
                <div className="flex items-start gap-2">
                  <CalendarDays size={15} className="text-slate-400 mt-0.5 flex-shrink-0" />
                  <div>
                    <p className="text-xs text-slate-400">{isAr ? 'تاريخ الاستحقاق' : 'Due Date'}</p>
                    <p className="text-sm text-slate-700 font-medium">{formatDate(dueDate, fmtLocale)}</p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Show the real QR only; no development placeholder. */}
          {isVatRegistered && qrDataUrl && (
            <div className="flex flex-col items-center gap-2 flex-shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrDataUrl} width={112} height={112} alt={isAr ? 'رمز التحقق الضريبي' : 'Tax verification QR code'} />
              <p className="text-[10px] text-slate-400 text-center max-w-[7rem]">
                {isAr ? 'رمز التحقق الضريبي' : 'Tax verification QR code'}
              </p>
            </div>
          )}
        </div>
      </Card>

      {/* ── Seller + Buyer ───────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle>
              <div className="flex items-center gap-2">
                <Building2 size={16} className="text-brand-600" />
                {isAr ? 'بيانات المورد' : 'Supplier Details'}
              </div>
            </CardTitle>
          </CardHeader>
          <dl className="space-y-2 text-sm">
            {(sellerNameAr || sellerNameEn) && (
              <div>
                <dt className="text-xs text-slate-400">{isAr ? 'اسم الشركة' : 'Company Name'}</dt>
                <dd className="text-slate-900 font-semibold mt-0.5">
                  {isAr ? (sellerNameAr || sellerNameEn) : (sellerNameEn || sellerNameAr)}
                </dd>
              </div>
            )}
            {isVatRegistered && invoice.sellerVatNumber && (
              <div>
                <dt className="text-xs text-slate-400">{isAr ? 'الرقم الضريبي' : 'VAT Number'}</dt>
                <dd className="text-slate-700 font-mono mt-0.5">{invoice.sellerVatNumber}</dd>
              </div>
            )}
            {invoice.sellerCrNumber && (
              <div>
                <dt className="text-xs text-slate-400">{isAr ? 'رقم السجل التجاري' : 'CR Number'}</dt>
                <dd className="text-slate-700 font-mono mt-0.5">{invoice.sellerCrNumber}</dd>
              </div>
            )}
            {invoice.sellerAddress && (
              <div>
                <dt className="text-xs text-slate-400">{isAr ? 'العنوان' : 'Address'}</dt>
                <dd className="text-slate-700 mt-0.5">{invoice.sellerAddress}</dd>
              </div>
            )}
            {!sellerNameAr && !sellerNameEn && (
              <p className="text-xs text-slate-400 italic">
                {isAr ? 'أضف بيانات الوكالة من الإعدادات أو حدّد المورد عند إنشاء الفاتورة' : 'Add agency info from Settings or specify supplier when creating the invoice'}
              </p>
            )}

          </dl>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              <div className="flex items-center gap-2">
                <User size={16} className="text-slate-500" />
                {isAr ? 'بيانات المشتري' : 'Buyer Details'}
              </div>
            </CardTitle>
          </CardHeader>
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="text-xs text-slate-400">{isAr ? 'الاسم' : 'Name'}</dt>
              <dd className="text-slate-900 font-semibold mt-0.5">{customerName}</dd>
            </div>
            {invoice.buyerPhone && (
              <div>
                <dt className="text-xs text-slate-400">{isAr ? 'رقم الهاتف' : 'Phone'}</dt>
                <dd className="text-slate-700 font-mono mt-0.5" dir="rtl">{invoice.buyerPhone}</dd>
              </div>
            )}
            {invoice.buyerVatNumber && <div>
              <dt className="text-xs text-slate-500">{isAr ? 'الرقم الضريبي للمشتري' : 'Buyer VAT number'}</dt>
              <dd dir="ltr" className="font-mono text-sm">{invoice.buyerVatNumber}</dd>
            </div>}
            {invoice.buyerAddress && <div>
              <dt className="text-xs text-slate-500">{isAr ? 'عنوان المشتري' : 'Buyer address'}</dt>
              <dd className="text-sm">{buyerAddressText(invoice.buyerAddress)}</dd>
            </div>}
            {invoice.buyerNationalId && (
              <div>
                <dt className="text-xs text-slate-400">{isAr ? 'الرقم الضريبي' : 'VAT Number'}</dt>
                <dd className="text-slate-700 font-mono mt-0.5">{invoice.buyerNationalId}</dd>
              </div>
            )}
            <div>
              <dt className="text-xs text-slate-400">{isCreditNote ? (isAr ? 'نوع المستند' : 'Document type') : (isAr ? 'رقم الحجز' : 'Booking Ref')}</dt>
              <dd className="mt-0.5" dir="rtl">
                {isCreditNote ? <span>{isAr ? 'إشعار دائن' : 'Credit note'}</span> : invoice.bookingId ? (canReadBookings ? <Link href={`/${locale}/bookings/${invoice.bookingId}`} className="text-brand-700 font-mono hover:underline text-sm"><bdi>{resolvedBookingNumber || (isAr ? 'حجز مرتبط' : 'Linked booking')}</bdi></Link> : <bdi className="font-mono text-sm">{resolvedBookingNumber || (isAr ? 'حجز مرتبط' : 'Linked booking')}</bdi>) : <span>{isAr?'فاتورة مستقلة':'Standalone invoice'}</span>}
              </dd>
            </div>
          </dl>
        </Card>
      </div>

      {/* ── Line items table ─────────────────────────────────────────────────── */}
      <Card padding="none">
        <div className="px-6 py-4 border-b border-surface-border">
          <h2 className="text-base font-semibold text-slate-900">
            {isCreditNote ? (isAr ? 'بنود الإشعار الدائن' : 'Credit note items') : (isAr ? 'بنود الفاتورة' : 'Invoice Items')}
          </h2>
        </div>
        <div className="divide-y divide-surface-border sm:hidden print:hidden" data-invoice-mobile-lines>
          {lines.map((line, index) => <article key={index} className="space-y-3 p-4">
            <h3 className="break-words font-medium text-content-primary">{!isAr && line.descriptionEn ? line.descriptionEn : line.description}</h3>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {([
                [isAr ? 'الكمية' : 'Quantity', String(line.quantity)],
                [isAr ? 'سعر الوحدة' : 'Unit price', formatCurrency(line.unitPriceHalalas, fmtLocale)],
                [isAr ? 'خصم الوحدة' : 'Unit discount', formatCurrency(line.unitDiscountHalalas || 0, fmtLocale)],
                ...(isVatRegistered ? [[isAr ? 'التصنيف الضريبي' : 'VAT category', vatCategoryLabel(line.vatCategory, isAr)], [isAr ? 'مبلغ الضريبة' : 'VAT amount', formatCurrency(line.vatHalalas, fmtLocale)]] : []),
                [isAr ? 'إجمالي البند' : 'Line total', formatCurrency(line.totalHalalas, fmtLocale)],
              ]).map(([label, value]) => <div key={label}><dt className="text-content-secondary">{label}</dt><dd className="break-words font-semibold tabular-nums text-content-primary">{value}</dd></div>)}
            </dl>
          </article>)}
        </div>
        <div className="hidden overflow-x-auto sm:block print:block">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-surface-border bg-surface-elevated">
                <th className="text-start ps-6 pe-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  {isAr ? 'الوصف' : 'Description'}
                </th>
                <th className="text-center px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider w-16">
                  {isAr ? 'الكمية' : 'Qty'}
                </th>
                <th className="text-end px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  {isAr ? 'سعر الوحدة' : 'Unit Price'}
                </th>
                {isVatRegistered && (
                  <>
                    <th className="text-center px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider w-20">
                      {isAr ? 'ض.ق.م %' : 'VAT %'}
                    </th>
                    <th className="text-end px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      {isAr ? 'مبلغ الضريبة' : 'VAT Amt'}
                    </th>
                  </>
                )}
                <th className="text-end ps-4 pe-6 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                  {isAr ? 'الإجمالي' : 'Total'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-border">
              {lines.map((line) => (
                <tr key={line.description} className="hover:bg-surface-elevated transition-colors">
                  <td className="ps-6 pe-4 py-4">
                    <p className="text-slate-900 font-medium">{line.description}</p>
                    {line.descriptionEn && line.description !== line.descriptionEn && (
                      <p className="text-xs text-slate-400">{isAr ? line.descriptionEn : line.description}</p>
                    )}
                  </td>
                  <td className="px-4 py-4 text-center text-slate-600">
                    {line.quantity}
                  </td>
                  <td className="px-4 py-4 text-end text-slate-600">
                    {formatCurrency(line.unitPriceHalalas, fmtLocale)}
                    {!!line.unitDiscountHalalas && <p className="text-xs text-slate-600">
                      {isAr ? 'خصم الوحدة' : 'Unit discount'} · {formatCurrency(line.unitDiscountHalalas, fmtLocale)}
                    </p>}
                  </td>
                  {isVatRegistered && (
                    <>
                      <td className="px-4 py-4 text-center">
                        {line.vatHalalas === 0 ? (
                          <span className="text-xs bg-slate-100 text-slate-500 px-2 py-0.5 rounded font-medium">
                            {vatCategoryLabel(line.vatCategory, isAr)}
                          </span>
                        ) : (
                          <span className="text-slate-600">
                            {line.unitPriceHalalas > 0
                              ? `${Math.round(line.vatHalalas / (line.unitPriceHalalas * line.quantity) * 100)}%`
                              : '15%'}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-4 text-end text-slate-600">
                        {formatCurrency(line.vatHalalas, fmtLocale)}
                      </td>
                    </>
                  )}
                  <td className="ps-4 pe-6 py-4 text-end font-semibold text-slate-900">
                    {formatCurrency(line.totalHalalas, fmtLocale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Totals */}
        <div className="border-t border-surface-border">
          <div className="flex justify-end px-6 py-4">
            <div className="w-full sm:w-80 space-y-2">
              {isVatRegistered && (
                <>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-500">{isAr ? 'المجموع (قبل الضريبة)' : 'Subtotal (excl. VAT)'}</span>
                    <span className="text-slate-700 font-medium">{formatCurrency(subtotalExclVat, fmtLocale)}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-500">{isAr ? 'ضريبة القيمة المضافة' : 'VAT'}</span>
                    <span className="text-slate-700 font-medium">{formatCurrency(totalVat, fmtLocale)}</span>
                  </div>
                </>
              )}
              <div className="border-t border-slate-200 pt-2 mt-1">
                <div className="flex items-center justify-between">
                  <span className="text-base font-bold text-slate-900">
                    {isAr ? 'الإجمالي الكلي' : 'Grand Total'}
                  </span>
                  <span className="text-xl font-bold text-brand-700">
                    {formatCurrency(grandTotal, fmtLocale)}
                  </span>
                </div>
                {isVatRegistered && (
                  <p className="text-xs text-slate-400 mt-1 text-end">
                    {isAr ? 'شامل ضريبة القيمة المضافة' : 'Inclusive of VAT'}
                  </p>
                )}
              </div>

              {/* Payment summary */}
              {amountPaid > 0 && !isCreditNote && (
                <div className="flex items-center justify-between text-sm text-emerald-700 font-medium">
                  <span>{isAr ? 'صافي المحصّل' : 'Net collected'}</span>
                  <span className="tabular-nums">{formatCurrency(amountPaid, fmtLocale)}</span>
                </div>
              )}
              {creditedTotal > 0 && !isCreditNote && (
                <div className="flex items-center justify-between text-sm text-purple-700 font-medium">
                  <span>{isAr ? 'الإشعارات الدائنة' : 'Credit Notes'}</span>
                  <span className="tabular-nums">{formatCurrency(creditedTotal, fmtLocale)}</span>
                </div>
              )}
              {amountDue > 0 && (
                <div className="flex items-center justify-between text-sm text-red-600 font-bold">
                  <span>{isAr ? 'المتبقي' : 'Balance Due'}</span>
                  <span className="tabular-nums">{formatCurrency(amountDue, fmtLocale)}</span>
                </div>
              )}
              {refundableCredit > 0 && (
                <div className="space-y-2 border-t border-slate-200 pt-2">
                  <div className="flex items-center justify-between text-sm font-semibold text-emerald-700">
                    <span>{isAr ? 'رصيد العميل الدائن' : 'Customer credit'}</span>
                    <span className="tabular-nums">{formatCurrency(refundableCredit, fmtLocale)}</span>
                  </div>
                  {canRefund && (
                    <button type="button" onClick={() => setShowCreditRefund(true)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                      {isAr ? 'استرداد الرصيد الدائن' : 'Refund customer credit'}
                    </button>
                  )}
                </div>
              )}
              {refundVoucher && (
                <p className="text-sm text-emerald-700" role="status">
                  {isAr ? 'تم تسجيل الاسترداد بسند' : 'Refund recorded as voucher'} <bdi>{refundVoucher}</bdi>
                </p>
              )}

              {/* Payment action */}
              {isCreditNote ? <p className="mt-3 text-sm font-semibold text-amber-800">{isAr ? 'إشعار دائن — لا يمثل تحصيلًا نقديًا' : 'Credit note — not a cash collection'}</p> : invoice.status === 'cancelled' ? (
                <p className="text-sm text-slate-600">{isAr ? 'فاتورة ملغاة' : 'Invoice cancelled'}</p>
              ) : invoice.status === 'refunded' ? (
                <div className="mt-3 flex items-center justify-center gap-2 text-sm text-amber-700 font-medium">
                  <CheckCircle2 size={15} />
                  {isAr ? 'مستردة بالكامل' : 'Fully Refunded'}
                </div>
              ) : amountDue > 0 ? (
                <button
                  onClick={() => setShowPayment(true)}
                  className="mt-3 w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 transition-colors"
                >
                  <Receipt size={15} />
                  {isAr ? 'تسجيل دفعة' : 'Record Payment'}
                </button>
              ) : grandTotal > 0 && refundableCredit === 0 ? (
                <div className="mt-3 flex items-center justify-center gap-2 text-sm text-emerald-700 font-medium">
                  <CheckCircle2 size={15} />
                  {creditedTotal > 0
                    ? (isAr ? 'تمت التسوية بالكامل' : 'Fully Settled')
                    : (isAr ? 'مدفوعة بالكامل' : 'Fully Paid')}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </Card>

      {showCreditRefund && (
        <RefundCustomerCreditModal
          invoiceId={invoice.id} creditHalalas={refundableCredit} locale={locale}
          onClose={() => setShowCreditRefund(false)}
          onRefund={(paidHalalas, voucherNumber) => {
            setInvoice(current => current ? { ...current, paidHalalas } : current);
            setRefundVoucher(voucherNumber);
            setShowCreditRefund(false);
          }}
        />
      )}

      {/* ── Payment modal ──────────────────────────────────────────────────────── */}
      {!isCreditNote && <BookingPaymentPlanSection invoiceId={invoiceId} bookingId={invoice.bookingId || undefined}
        bookingNumber={invoice.bookingNumber ?? invoice.invoiceNumber} locale={locale} hasInvoice
        invoiceStatus={invoice.status}
        isCancelled={['cancelled', 'refunded', 'credit_noted', 'draft'].includes(invoice.status)}
        totalHalalas={invoice.totalHalalas} paidHalalas={invoice.paidHalalas} outstandingHalalas={amountDue}
        onChanged={refreshPlan} />}

      {showPayment && invoice && (
        <ProcessPaymentModal
          bookingId={invoice.bookingId ?? undefined}
          invoiceId={invoice.id}
          agencyId={invoice.agencyId}
          remainingDueHalalas={amountDue}
          onClose={() => setShowPayment(false)}
          onSuccess={(remaining, current) => {
            if (current) {
              setInvoice({ ...invoice, ...current, paymentStatus: invoiceSettlementStatus(current) });
              return;
            }
            setInvoice({ ...invoice,
              paidHalalas: Math.max(0, grandTotal - creditedTotal - remaining),
              status: remaining === 0 ? 'paid' : 'partial',
              paymentStatus: remaining === 0 ? 'fully_paid' : 'partial',
            });
          }}
        />
      )}

      {/* ── Credit note modal ─────────────────────────────────────────────────── */}
      {canIssueCreditNote && showCreditNote && invoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center flex-shrink-0">
                <FileX size={20} className="text-red-600" />
              </div>
              <div>
                <h2 className="font-bold text-slate-800 text-lg">
                  {isAr ? 'إصدار إشعار دائن' : 'Issue Credit Note'}
                </h2>
                <p className="text-xs text-slate-500">
                  {isAr ? `للفاتورة رقم: ${invoice.invoiceNumber}` : `For invoice: ${invoice.invoiceNumber}`}
                </p>
              </div>
            </div>

            <div className="bg-slate-50 rounded-xl p-4 space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-600">{isAr ? 'أقصى مبلغ متاح للإشعار' : 'Maximum available credit'}</span>
                <span className="font-medium">{formatCurrency(creditNoteLimit, fmtLocale)}</span>
              </div>
              <label className="block font-medium text-slate-700">
                {isAr ? 'مبلغ الإشعار شامل الضريبة بالريال' : 'Credit amount including VAT (SAR)'}
                <input type="number" min="0.01" step="0.01" max={creditNoteLimit / 100}
                  value={creditNoteAmount} disabled={creditNoteBusy} onChange={event => setCreditNoteAmount(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" />
              </label>
              <p className="text-xs text-slate-600">
                {isAr ? 'يوزّع النظام المبلغ والضريبة على بنود الفاتورة الأصلية.' : 'The system allocates the credit and VAT across the original invoice lines.'}
              </p>
            </div>

            {/* Reason */}
            <div className="space-y-1.5">
              <label className="text-sm font-medium text-slate-700">
                {isAr ? 'سبب إصدار الإشعار الدائن' : 'Reason for credit note'}
                <span className="text-red-500 ms-1">*</span>
              </label>
              <textarea
                id="credit-note-reason"
                rows={3}
                placeholder={isAr ? 'أدخل سبب إصدار الإشعار الدائن...' : 'Enter reason for issuing credit note...'}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm
                           focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none"
              />
            </div>

            {creditNoteErr && (
              <div className="flex items-center gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
                <AlertTriangle size={15} className="flex-shrink-0" />
                {creditNoteErr}
              </div>
            )}

            <div className="flex gap-3">
              <button
                onClick={() => { setShowCreditNote(false); setCreditNoteErr(''); }}
                disabled={creditNoteBusy}
                className="flex-1 px-4 py-2.5 rounded-lg border border-slate-200 text-sm font-medium
                           text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                disabled={creditNoteBusy}
                onClick={async () => {
                  const reason = (document.getElementById('credit-note-reason') as HTMLTextAreaElement)?.value?.trim();
                  const creditAmountHalalas = Math.round(Number(creditNoteAmount) * 100);
                  if (!Number.isSafeInteger(creditAmountHalalas) || creditAmountHalalas <= 0 || creditAmountHalalas > creditNoteLimit) {
                    setCreditNoteErr(isAr ? 'أدخل مبلغًا صالحًا ضمن الحد المتاح' : 'Enter an amount within the available credit limit');
                    return;
                  }
                  if (!reason) {
                    setCreditNoteErr(isAr ? 'يرجى إدخال سبب الإشعار الدائن' : 'Please enter a reason');
                    return;
                  }
                  setCreditNoteBusy(true);
                  setCreditNoteErr('');
                  try {
                    const result = await apiFetch<{ currentInvoice: Pick<FirestoreInvoice, 'status' | 'paidHalalas' | 'creditedHalalas' | 'cancelledHalalas'> }>('/api/invoices/credit-note', {
                      method: 'POST',
                      body: JSON.stringify({
                        idempotencyKey:    creditNoteKey,
                        originalInvoiceId: invoice.id,
                        creditAmountHalalas,
                        expectedCancelledHalalas: invoice.cancelledHalalas ?? 0,
                        reason,
                        buyerNameAr:       invoice.buyerNameAr ?? '',
                      }),
                    });
                    setShowCreditNote(false);
                    setInvoice({ ...invoice, ...result.currentInvoice, paymentStatus: undefined });
                  } catch (e: unknown) {
                    setCreditNoteErr(
                      e instanceof Error ? e.message : (isAr ? 'حدث خطأ' : 'An error occurred'),
                    );
                  } finally {
                    setCreditNoteBusy(false);
                  }
                }}
                className="flex-1 px-4 py-2.5 rounded-lg bg-red-600 text-white text-sm font-medium
                           hover:bg-red-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {creditNoteBusy
                  ? <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  : <FileX size={15} />}
                {isAr ? 'إصدار الإشعار الدائن' : 'Issue Credit Note'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Cancel Invoice Modal ────────────────────────────────────────────── */}
      {showCancel && invoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-orange-100 flex items-center justify-center flex-shrink-0">
                <AlertTriangle size={20} className="text-orange-600" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-lg">
                  {isAr ? 'إلغاء الفاتورة' : 'Cancel Invoice'}
                </h3>
                <p className="text-xs text-slate-500">
                  {isAr ? `الفاتورة رقم: ${invoice.invoiceNumber}` : `Invoice: ${invoice.invoiceNumber}`}
                </p>
              </div>
            </div>

            <div className="bg-orange-50 border border-orange-200 rounded-xl p-3 text-sm text-orange-800">
              {isAr
                ? 'سيتم إلغاء الفاتورة وعكس قيودها المرحّلة مع حفظ القيود الأصلية وسجل المراجعة. لا يمكن التراجع عن الإلغاء.'
                : 'Cancels this invoice and reverses its posted journals, preserving the originals and audit history. Cancellation cannot be undone.'}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium text-slate-700">
                {isAr ? 'سبب الإلغاء' : 'Cancellation Reason'}
                <span className="text-red-500 ms-1">*</span>
              </label>
              <textarea
                id="cancel-invoice-reason"
                rows={3}
                placeholder={isAr ? 'أدخل سبب إلغاء الفاتورة...' : 'Enter reason for cancellation...'}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm
                           focus:outline-none focus:ring-2 focus:ring-orange-500 resize-none"
              />
            </div>

            {cancelErr && (
              <div className="flex items-center gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
                <AlertTriangle size={15} className="flex-shrink-0" />
                {cancelErr}
              </div>
            )}

            <div className="flex gap-3">
              <button
                onClick={() => { setShowCancel(false); setCancelErr(''); }}
                disabled={cancelBusy}
                className="flex-1 px-4 py-2.5 rounded-lg border border-slate-200 text-sm font-medium
                           text-slate-700 hover:bg-slate-50 transition-colors disabled:opacity-50"
              >
                {isAr ? 'رجوع' : 'Back'}
              </button>
              <button
                disabled={cancelBusy}
                onClick={async () => {
                  const reason = (document.getElementById('cancel-invoice-reason') as HTMLTextAreaElement)?.value?.trim();
                  if (!reason) {
                    setCancelErr(isAr ? 'يرجى إدخال سبب الإلغاء' : 'Please enter a reason');
                    return;
                  }
                  setCancelBusy(true);
                  setCancelErr('');
                  try {
                    await apiFetch(`/api/invoices/${invoice.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify({ action: 'cancel', reason }),
                    });
                    setShowCancel(false);
                    setInvoice({ ...invoice, status: 'cancelled' });
                    const data = await apiFetch<{ invoice: FirestoreInvoice }>(`/api/invoices/${invoice.id}`);
                    setInvoice(data.invoice);
                  } catch (e: unknown) {
                    setCancelErr(e instanceof Error ? e.message : (isAr ? 'حدث خطأ' : 'An error occurred'));
                  } finally {
                    setCancelBusy(false);
                  }
                }}
                className="flex-1 px-4 py-2.5 rounded-lg bg-orange-600 text-white text-sm font-medium
                           hover:bg-orange-700 transition-colors disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {cancelBusy
                  ? <span className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  : <AlertTriangle size={15} />}
                {isAr ? 'تأكيد الإلغاء' : 'Confirm Cancel'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
