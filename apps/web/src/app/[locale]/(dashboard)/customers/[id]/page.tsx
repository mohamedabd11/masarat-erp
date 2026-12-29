'use client';

import { useRouter } from 'next/navigation';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { useState, useEffect } from 'react';
import { CustomerOpeningSection } from '@/components/customers/CustomerOpeningSection';
import Link from 'next/link';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Spinner } from '@/components/ui/Spinner';
import { formatCurrency, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { useAuth } from '@masarat/firebase';
import { apiFetch, ApiError } from '@/lib/api-client';
import { isCreditNote, signedInvoiceTotal } from '@/lib/invoice-presentation';
import { NationalAddressInputs } from '@/components/customers/NationalAddressInputs';
import { BUYER_ADDRESS_ERROR_AR, BUYER_ADDRESS_ERROR_EN, buyerAddressFromForm, buyerAddressText, readBuyerAddress, type BuyerAddress } from '@/lib/buyer-address';
import {
  ArrowRight, ArrowLeft, User, Phone, Mail, BookOpen, TrendingUp,
  Calendar, Printer, AlertCircle, CheckCircle2,
  ChevronDown, Star, Award, Crown, Users,
} from 'lucide-react';

// ─── Types ────────────────────────────────────────────────────────────────────

type EntryType = 'invoice' | 'payment' | 'refund' | 'adjustment';

interface StatementEntry {
  id: string;
  date: Date;
  createdAt?: string;
  type: EntryType;
  descAr: string;
  descEn: string;
  reference: string;
  debitH: number;
  creditH: number;
}

interface CustomerData {
  id: string;
  updatedAt:string;
  nameAr: string;
  nameEn: string;
  phone: string;
  email: string;
  vatNumber: string | null;
  nationalAddress: BuyerAddress | null;
  nationality: string;
  nationalId: string;
  tier: 'standard' | 'silver' | 'gold' | 'platinum';
  totalBookings: number;
  totalSpentHalalas: number;
  totalPaid: number;
  unappliedReceiptHalalas: number;
  truncated: boolean;
  outstandingHalalas: number;
  refundableCreditHalalas: number;
  netBalanceHalalas: number;
  createdAt: Date;
  statement: StatementEntry[];
  isActive: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const TIER_META: Record<string, { ar: string; en: string; icon: typeof Users; bg: string; text: string }> = {
  standard: { ar: 'عادي',    en: 'Standard', icon: Users,  bg: 'bg-slate-100',  text: 'text-slate-600' },
  silver:   { ar: 'فضي',     en: 'Silver',   icon: Star,   bg: 'bg-slate-200',  text: 'text-slate-700' },
  gold:     { ar: 'ذهبي',    en: 'Gold',     icon: Award,  bg: 'bg-amber-100',  text: 'text-amber-700' },
  platinum: { ar: 'بلاتيني', en: 'Platinum', icon: Crown,  bg: 'bg-purple-100', text: 'text-purple-700' },
};

const ENTRY_META: Record<EntryType, { ar: string; en: string; color: string }> = {
  invoice:    { ar: 'فاتورة',  en: 'Invoice',    color: 'text-red-600' },
  payment:    { ar: 'دفعة',    en: 'Payment',    color: 'text-emerald-600' },
  refund:     { ar: 'استرداد', en: 'Refund',     color: 'text-sky-600' },
  adjustment: { ar: 'تسوية',   en: 'Adjustment', color: 'text-amber-600' },
};

const METHOD_AR: Record<string, string> = {
  cash:          'نقداً',
  bank_transfer: 'تحويل بنكي',
  card:          'بطاقة ائتمان',
  online:        'دفع إلكتروني',
};

// ─── API response types ────────────────────────────────────────────────────────

interface ApiCustomer {
  id: string;
  updatedAt:string;
  nameAr: string;
  nameEn: string | null;
  phone: string | null;
  email: string | null;
  vatNumber: string | null;
  nationalAddress: BuyerAddress | null;
  nationality: string | null;
  nationalId: string | null;
  createdAt: string;
  isActive: boolean;
}

interface ApiBooking {
  id: string;
  totalPriceHalalas: number;
  paidHalalas: number;
}

interface ApiInvoice {
  id: string;
  invoiceNumber: string;
  totalHalalas: number;
  paidHalalas: number;
  type: string;
  status: string;
  issueDate: string | null;
  createdAt: string;
}

interface ApiPayment {
  id: string;
  amountHalalas: number;
  method: string;
  voucherNumber: string | null;
  date: string;
  createdAt: string;
  unapplied?: boolean;
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function CustomerDetailPage({ params }: { params: { locale: string; id: string } }) {
  return <SectionAccess feature="customers"><CustomerDetail params={params} /></SectionAccess>;
}

function CustomerDetail({ params }: { params: { locale: string; id: string } }) {
  const { locale, id } = params;
  const isAr     = locale === 'ar';
  const fmtLoc   = isAr ? 'ar-SA' : 'en-SA';
  const BackIcon = isAr ? ArrowRight : ArrowLeft;
  const { user } = useAuth();

  const { canAccess, canWrite, isLoading } = useSubscription();
  const canReadStatement = !isLoading && canAccess('invoices') && canAccess('payments');
  const [reloadCustomer,setReloadCustomer]=useState(0);
  const canPostOpening=!isLoading&&canAccess('accounting')&&['owner','admin','manager','accountant'].includes(user?.claims?.role??'');
  const canReadBookings = !isLoading && canAccess('bookings');
  const [customer, setCustomer]               = useState<CustomerData | null>(null);
  const [loading, setLoading]                 = useState(true);
  const [error, setError]                     = useState('');
  const [showFullStatement, setShowFullStatement] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editVersion,setEditVersion]=useState<string|null>(null);
  const [saving, setSaving] = useState(false);
  const [editError, setEditError] = useState('');
  const router = useRouter();
  const [recordAction, setRecordAction] = useState<'delete' | 'archive' | 'restore' | null>(null);
  const [recordError, setRecordError] = useState('');
  const canManageRecord = ['owner', 'admin', 'manager'].includes(user?.claims?.role ?? '');

  async function updateRecord() {
    if (!recordAction || saving) return;
    setSaving(true);
    setRecordError('');
    try {
      if (recordAction === 'delete') {
        await apiFetch(`/api/customers/${id}`, { method: 'DELETE' });
        router.replace(`/${locale}/customers`);
        return;
      }
      const isActive = recordAction === 'restore';
      const {customer:saved}=await apiFetch<{customer:ApiCustomer}>(`/api/customers/${id}`, { method: 'PATCH', body: JSON.stringify({ isActive }) });
      setCustomer(current => current && { ...current, isActive,updatedAt:saved.updatedAt });
      setRecordAction(null);
    } catch (err) {
      setRecordError(isAr && err instanceof Error ? err.message
        : isAr ? 'تعذّر حفظ الإجراء' : 'Could not complete this action');
    } finally {
      setSaving(false);
    }
  }

  const canEdit = ['owner', 'admin', 'manager', 'accountant', 'staff', 'agent'].includes(user?.claims?.role ?? '');

  async function saveCustomer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const fields = Object.fromEntries(['nameAr', 'nameEn', 'phone', 'email', 'vatNumber'].map(key => [key, String(data.get(key) ?? '').trim()]));
    const addressFields = buyerAddressFromForm(data);
    const nationalAddress = readBuyerAddress(addressFields);
    if (addressFields && !nationalAddress) {
      setEditError(isAr ? BUYER_ADDRESS_ERROR_AR : BUYER_ADDRESS_ERROR_EN);
      return;
    }
    setSaving(true);
    setEditError('');
    try {
      const { customer: saved } = await apiFetch<{ customer: ApiCustomer }>(`/api/customers/${id}`, {
        method: 'PATCH', body: JSON.stringify({ ...fields, nationalAddress,expectedUpdatedAt:editVersion }),
      });
      setCustomer(current => current && { ...current, nameAr: saved.nameAr, nameEn: saved.nameEn ?? '',
        updatedAt:saved.updatedAt, phone: saved.phone ?? '', email: saved.email ?? '', vatNumber: saved.vatNumber, nationalAddress: saved.nationalAddress });
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof ApiError&&err.code==='customer_version_conflict'?(isAr?'تغيرت بيانات العميل في نافذة أخرى. أعد تحميل البيانات قبل حفظ التعديل.':'Customer details changed in another tab. Reload before saving your changes.'):err instanceof Error?err.message:(isAr?'تعذّر حفظ بيانات العميل':'Unable to save customer details'));
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    if (!user || isLoading) return;
    setLoading(true);
    let cancelled = false;

    async function load() {
      try {
        const custRes = await apiFetch<{
          customer: ApiCustomer;
          statement?: {
            totalInvoiced: number; totalPaid: number; outstanding: number; openingBalanceHalalas: number;
            netBalanceHalalas: number; refundableCreditHalalas: number;
            unappliedReceiptHalalas: number;
          };
          recentInvoices?: ApiInvoice[];
          recentPayments?: ApiPayment[];
          recentReceipts?: ApiPayment[];
          openingEntries?: {id:string;date:string;entryNumber:string;reference:string|null;source:string;debitHalalas:number;creditHalalas:number}[];
          statementTruncated?: boolean;
        }>(`/api/customers/${id}`);
        if (cancelled) return;
        const cust = custRes.customer;

        const bookingsRes = canReadBookings
          ? await apiFetch<{ bookings: ApiBooking[]; pagination?: { total: number } }>(`/api/bookings?customerId=${id}`)
          : { bookings: [], pagination: { total: 0 } };
        if (cancelled) return;

        const bookingList = bookingsRes.bookings;
        const invoiceList = custRes.recentInvoices ?? [];
        const paymentList = [
          ...(custRes.recentPayments ?? []).map(row => ({ ...row, key: `pay-${row.id}` })),
          ...(custRes.recentReceipts ?? []).map(row => ({ ...row, key: `receipt-${row.id}` })),
        ];

        // 3. Build statement entries
        const statement: StatementEntry[] = [];

        for(const entry of custRes.openingEntries??[]){
          const reverse=entry.source==='customer_opening_reversal';
          statement.push({id:entry.id,date:new Date(entry.date),type:'adjustment',reference:entry.entryNumber,
            descAr:reverse?'عكس رصيد افتتاحي':'رصيد افتتاحي مرحّل',descEn:reverse?'Opening reversal':'Posted opening balance',debitH:entry.debitHalalas,creditH:entry.creditHalalas});
        }
        if (!custRes.openingEntries?.length && custRes.statement?.openingBalanceHalalas) {
          statement.push({
            id: 'opening', date: new Date(0), type: 'adjustment', reference: '—',
            descAr: 'رصيد افتتاحي سابق غير مرحّل بهذا المسار', descEn: 'Legacy opening balance without a posting in this workflow',
            debitH: custRes.statement.openingBalanceHalalas, creditH: 0,
          });
        }

        for (const inv of invoiceList) {
          if (inv.status === 'cancelled' || inv.status === 'draft') continue;
          const issueDate = inv.issueDate
            ? new Date(inv.issueDate)
            : new Date(inv.createdAt);
          const invNumber = inv.invoiceNumber ?? inv.id;

          const creditNote = isCreditNote(inv);
          const signedTotal = signedInvoiceTotal(inv);
          statement.push({
            id:        `inv-${inv.id}`,
            date:      issueDate,
            createdAt: inv.createdAt,
            type:      creditNote ? 'adjustment' : 'invoice',
            descAr:    creditNote ? `إشعار دائن — ${invNumber}` : `فاتورة — ${invNumber}`,
            descEn:    creditNote ? `Credit Note — ${invNumber}` : `Invoice — ${invNumber}`,
            reference: invNumber,
            debitH:    creditNote ? 0 : Math.max(0, signedTotal),
            creditH:   creditNote ? Math.abs(signedTotal) : 0,
          });
        }

        for (const pay of paymentList) {
          const amount       = pay.amountHalalas ?? 0;
          const amountAbs    = Math.abs(amount);
          const receivedAt   = pay.date ? new Date(pay.date) : new Date(pay.createdAt);
          const method        = pay.method ?? 'cash';
          const methodAr      = METHOD_AR[method] ?? 'دفعة';
          const receiptNumber = pay.voucherNumber ?? pay.id;
          const isRefund      = amount < 0;

          statement.push({
            id:       pay.key,
            date:     receivedAt,
            createdAt: pay.createdAt,
            type:     isRefund ? 'refund' : 'payment',
            descAr:   isRefund
              ? `استرداد — ${receiptNumber}`
              : `${pay.unapplied ? 'سند قبض غير مخصص' : 'دفعة'} — ${methodAr} — ${receiptNumber}`,
            descEn:   isRefund
              ? `Refund — ${receiptNumber}`
              : `${pay.unapplied ? 'Unapplied receipt' : 'Payment'} — ${method} — ${receiptNumber}`,
            reference: receiptNumber,
            debitH:   isRefund ? amountAbs : 0,
            creditH:  isRefund ? 0 : amountAbs,
          });
        }

        // 4. KPIs
        const { totalInvoiced: totalSpentHalalas, outstanding: outstandingHalalas,
          totalPaid, unappliedReceiptHalalas, refundableCreditHalalas, netBalanceHalalas } = custRes.statement ?? {
            totalInvoiced: 0, outstanding: 0, totalPaid: 0, unappliedReceiptHalalas: 0, refundableCreditHalalas: 0, netBalanceHalalas: 0,
          };

        setCustomer({
          id:                cust.id,
          nameAr:            cust.nameAr ?? '',
          nameEn:            cust.nameEn ?? '',
          phone:             cust.phone ?? '',
          email:             cust.email ?? '',
          vatNumber:         cust.vatNumber,
          nationalAddress:   cust.nationalAddress,
          nationality:       cust.nationality ?? '',
          nationalId:        cust.nationalId ?? '',
          tier:              'standard',
          totalBookings:     bookingsRes.pagination?.total ?? bookingList.length,
          totalSpentHalalas,
          totalPaid,
          unappliedReceiptHalalas,
          truncated: custRes.statementTruncated ?? false,
          outstandingHalalas,
          refundableCreditHalalas,
          netBalanceHalalas,
          createdAt:         new Date(cust.createdAt),
          updatedAt: cust.updatedAt,
          statement,
          isActive: cust.isActive,
        });
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'حدث خطأ';
          setError(msg.includes('404') || msg.includes('غير موجود')
            ? (isAr ? 'العميل غير موجود' : 'Customer not found')
            : msg);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [id, user, isAr, isLoading, canReadStatement, canReadBookings, reloadCustomer]);

  // ── Loading state ─────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error || !customer) {
    return (
      <div className="flex flex-col items-center justify-center py-24 gap-4">
        <AlertCircle size={48} className="text-slate-300" />
        <p className="text-slate-500 text-lg font-medium">
          {error || (isAr ? 'العميل غير موجود' : 'Customer not found')}
        </p>
        <Link href={`/${locale}/customers`} className="text-brand-600 text-sm font-semibold hover:underline">
          {isAr ? 'العودة للعملاء' : 'Back to Customers'}
        </Link>
      </div>
    );
  }

  // ── Running balance ───────────────────────────────────────────────────────

  const sorted = [...customer.statement].sort((a, b) =>
    a.date.getTime() - b.date.getTime() || (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id.localeCompare(b.id),
  );
  let runningBalance = 0;
  const enriched = sorted.map(e => {
    if (!customer.truncated) runningBalance += e.debitH - e.creditH;
    return { ...e, balance: runningBalance };
  }).reverse();

  const displayedEntries = showFullStatement ? enriched : enriched.slice(0, 8);
  const tierMeta  = TIER_META[customer.tier] ?? TIER_META['standard']!;
  const TierIcon  = tierMeta.icon;

  return (
    <div className="max-w-5xl mx-auto space-y-6">

      {/* Header */}
      <div className="flex items-center gap-4">
        <Link
          href={`/${locale}/customers`}
          className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors"
        >
          <BackIcon size={18} />
        </Link>
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900">
              {isAr ? customer.nameAr : (customer.nameEn || customer.nameAr)}
            </h1>
            <span className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-xs font-bold',
              tierMeta.bg, tierMeta.text,
            )}>
              <TierIcon size={11} />
              {isAr ? tierMeta.ar : tierMeta.en}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {canEdit && <Button size="sm" variant="outline" onClick={() => { setEditError(''); setEditVersion(customer.updatedAt); setEditing(true); }}>
            {isAr ? 'تعديل العميل' : 'Edit customer'}
          </Button>}
          {canManageRecord && <>
            <Button size="sm" variant="outline" onClick={() => { setRecordError(''); setRecordAction(customer.isActive ? 'archive' : 'restore'); }}>
              {customer.isActive ? (isAr ? 'تعطيل العميل' : 'Deactivate customer') : (isAr ? 'إعادة تفعيل العميل' : 'Reactivate customer')}
            </Button>
            <Button size="sm" variant="outline" className="text-red-700" onClick={() => { setRecordError(''); setRecordAction('delete'); }}>
              {isAr ? 'حذف العميل' : 'Delete customer'}
            </Button>
          </>}
          {canReadStatement && <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <Printer size={14} />
            {isAr ? 'طباعة الكشف' : 'Print Statement'}
          </button>}
          {canWrite('bookings') && customer.isActive && <Link href={`/${locale}/bookings/new?customerId=${customer.id}`}>
            <Button size="sm">
              <BookOpen size={14} />
              {isAr ? 'حجز جديد' : 'New Booking'}
            </Button>
          </Link>}
        </div>
      </div>

      {!customer.isActive && <p className="text-sm text-slate-600">{isAr ? 'سجل عميل معطّل' : 'Inactive customer record'}</p>}
      {recordAction && <Card className="space-y-3 print:hidden">
        <p className="text-sm">{recordAction === 'delete'
          ? (isAr ? 'هل تريد حذف سجل العميل؟ يُسمح بالحذف للسجل الخالي من الرصيد والمستندات.' : 'Delete this customer record? Only records without a balance or linked documents can be deleted.')
          : recordAction === 'archive'
            ? (isAr ? 'سيُخفى العميل من القوائم النشطة مع الاحتفاظ بتاريخه.' : 'The customer will leave active lists and retain their history.')
            : (isAr ? 'سيعود العميل إلى القوائم النشطة.' : 'The customer will return to active lists.')}</p>
        {recordError && <p role="alert" className="text-sm text-red-700">{recordError}</p>}
        <div className="flex gap-2">
          <Button type="button" size="sm" loading={saving} variant={recordAction === 'delete' ? 'danger' : 'primary'} onClick={() => void updateRecord()}>
            {isAr ? 'تأكيد' : 'Confirm'}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setRecordAction(null)}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
        </div>
      </Card>}
      {editing && <Card className="print:hidden">
        <form onSubmit={saveCustomer} className="grid gap-4 sm:grid-cols-2">
          <Input name="nameAr" label={isAr ? 'الاسم بالعربي' : 'Arabic name'} defaultValue={customer.nameAr} required />
          <Input name="nameEn" label={isAr ? 'الاسم بالإنجليزية' : 'English name'} defaultValue={customer.nameEn} />
          <Input name="phone" type="tel" label={isAr ? 'الجوال' : 'Phone'} defaultValue={customer.phone} />
          <Input name="email" type="email" label={isAr ? 'البريد الإلكتروني' : 'Email'} defaultValue={customer.email} />
          <Input name="vatNumber" label={isAr ? 'الرقم الضريبي' : 'VAT number'} dir="ltr"
            inputMode="numeric" maxLength={15} defaultValue={customer.vatNumber ?? ''} />
          <NationalAddressInputs isAr={isAr} address={customer.nationalAddress} />
          {editError && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{editError}</p>}
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" loading={saving}>{isAr ? 'حفظ' : 'Save'}</Button>
            <Button type="button" disabled={saving} variant="outline" onClick={() => setEditing(false)}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
          </div>
        </form>
      </Card>}

      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-6">

        {/* Left: Profile + KPIs */}
        <div className="space-y-4">
          <Card>
            <div className="flex flex-col items-center text-center pb-4 border-b border-surface-border mb-4">
              <div className="w-16 h-16 rounded-full bg-gradient-to-br from-brand-400 to-brand-700 flex items-center justify-center text-2xl font-bold text-white mb-3 shadow-sm">
                {customer.nameAr[0] ?? '؟'}
              </div>
              <h2 className="text-base font-bold text-slate-900">
                {isAr ? customer.nameAr : (customer.nameEn || customer.nameAr)}
              </h2>
              {customer.nationality && (
                <p className="text-sm text-slate-500 mt-0.5">{customer.nationality}</p>
              )}
            </div>
            <div className="space-y-3 text-sm">
              <div className="flex items-center gap-2.5 text-slate-600">
                <Phone size={14} className="text-slate-400 flex-shrink-0" />
                <span dir="ltr">{customer.phone || '—'}</span>
              </div>
              {customer.email && (
                <div className="flex items-center gap-2.5 text-slate-600">
                  <Mail size={14} className="text-slate-400 flex-shrink-0" />
                  <span className="truncate">{customer.email}</span>
                </div>
              )}
              {customer.nationalId && (
                <div className="flex items-center gap-2.5 text-slate-600">
                  <User size={14} className="text-slate-400 flex-shrink-0" />
                  <span dir="ltr" className="font-mono text-xs">{customer.nationalId}</span>
                </div>
              )}
              {customer.vatNumber && <p className="text-xs text-slate-600">
                {isAr ? 'الرقم الضريبي' : 'VAT number'} <bdi>{customer.vatNumber}</bdi>
              </p>}
              {customer.nationalAddress && <p className="text-xs text-slate-600">
                {isAr ? 'العنوان الوطني' : 'National address'} <span>{buyerAddressText(customer.nationalAddress)}</span>
              </p>}
              <div className="flex items-center gap-2.5 text-slate-600">
                <Calendar size={14} className="text-slate-400 flex-shrink-0" />
                <span className="text-xs">
                  {isAr ? 'عميل منذ' : 'Since'} {formatDate(customer.createdAt, fmtLoc)}
                </span>
              </div>
            </div>
          </Card>

          {/* KPIs */}
          <div className="space-y-3">
            {canReadStatement && <p className="text-xs text-slate-500">{isAr
              ? 'صافي الفواتير يشمل تخفيض الإشعارات الدائنة ويستبعد المسودات والملغاة؛ يختلف عن قيمة الحجوزات غير الملغاة في القائمة وعن المحصّل النقدي.'
              : 'Net invoices deduct credit notes and exclude drafts and cancelled invoices; this differs from non-cancelled booking value in the directory and from cash collected.'}</p>}
            {[
              {
                icon: <BookOpen size={16} />,
                bg: 'bg-brand-50', color: 'text-brand-600',
                label: isAr ? 'كل الحجوزات (بما فيها الملغاة)' : 'All Bookings (Including Cancelled)',
                value: customer.totalBookings.toString(),
              },
              {
                icon: <TrendingUp size={16} />,
                bg: 'bg-emerald-50', color: 'text-emerald-600',
                label: isAr ? 'صافي الفواتير بعد الإشعارات' : 'Net Invoices after Credit Notes',
                value: formatCurrency(customer.totalSpentHalalas, fmtLoc),
              },
              {
                icon: customer.outstandingHalalas > 0
                  ? <AlertCircle size={16} />
                  : <CheckCircle2 size={16} />,
                bg:    customer.outstandingHalalas > 0 ? 'bg-red-50'     : 'bg-emerald-50',
                color: customer.outstandingHalalas > 0 ? 'text-red-600'  : 'text-emerald-600',
                label: isAr ? 'الرصيد المستحق' : 'Outstanding',
                value: customer.outstandingHalalas > 0
                  ? formatCurrency(customer.outstandingHalalas, fmtLoc)
                  : (isAr ? 'لا يوجد' : 'None'),
              },
            ].filter((_, index) => canReadStatement || (canReadBookings && index === 0)).map(k => (
              <div key={k.label} className="flex items-center gap-3 p-3.5 bg-white border border-slate-100 rounded-xl">
                <div className={cn('p-2 rounded-lg flex-shrink-0', k.bg)}>
                  <span className={k.color}>{k.icon}</span>
                </div>
                <div className="min-w-0">
                  <p className="text-xs text-slate-400 font-semibold uppercase tracking-wide">{k.label}</p>
                  <p className="text-sm font-bold text-slate-900 tabular-nums [overflow-wrap:anywhere]">{k.value}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Account Statement */}
        {canReadStatement && <div className="space-y-4">

          {/* Outstanding alert */}
          {customer.outstandingHalalas > 0 && (
            <div className="flex items-center gap-3 px-4 py-3 bg-red-50 border border-red-200 rounded-xl">
              <AlertCircle size={18} className="text-red-600 flex-shrink-0" />
              <div className="flex-1">
                <p className="text-sm font-bold text-red-700">
                  {isAr
                    ? `مبلغ مستحق: ${formatCurrency(customer.outstandingHalalas, fmtLoc)}`
                    : `Outstanding: ${formatCurrency(customer.outstandingHalalas, fmtLoc)}`}
                </p>
                <p className="text-xs text-red-500">
                  {isAr ? 'يرجى متابعة التحصيل' : 'Follow up on collection required'}
                </p>
              </div>
            </div>
          )}

          {/* Empty state */}
          {enriched.length === 0 && (
            <Card>
              <div className="flex flex-col items-center justify-center py-12 gap-3">
                <BookOpen size={40} className="text-slate-200" />
                <p className="text-slate-400 text-sm font-medium">
                  {isAr ? 'لا توجد معاملات بعد' : 'No transactions yet'}
                </p>
                {canWrite('bookings') && <Link href={`/${locale}/bookings/new?customerId=${customer.id}`}>
                  <Button size="sm" variant="outline">
                    {isAr ? 'إنشاء حجز جديد' : 'Create First Booking'}
                  </Button>
                </Link>}
              </div>
            </Card>
          )}

          {canPostOpening&&<CustomerOpeningSection customerId={id} isAr={isAr} onChanged={()=>setReloadCustomer(n=>n+1)} />}

          {/* Statement table */}
          {enriched.length > 0 && (
            <Card padding="none">
              <div className="px-5 py-4 border-b border-surface-border flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {isAr ? 'كشف حساب العميل' : 'Customer Account Statement'}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {customer.truncated
                      ? (isAr ? 'الحركات الأخيرة فقط. الإجماليات تشمل كامل السجل، والرصيد الجاري مخفي.' : 'Recent entries only. Totals cover all activity. Running balance hidden.')
                      : (isAr ? 'صافي الحركات شاملاً سندات القبض السارية' : 'Net activity including active receipts')}
                  </p>
                </div>
                <button
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  <Printer size={12} />{isAr ? 'طباعة' : 'Print'}
                </button>
              </div>

              {/* Summary row */}
              <div className="grid grid-cols-2 gap-px bg-slate-100 sm:grid-cols-3">
                {[
                  { labelAr: 'صافي الفواتير',   labelEn: 'Net Invoiced', amount: customer.totalSpentHalalas,  color: 'text-red-600' },
                  { labelAr: 'صافي المدفوعات',   labelEn: 'Net Paid',    amount: customer.totalPaid, color: 'text-emerald-600' },
                  { labelAr: 'سندات قبض غير مخصصة', labelEn: 'Unapplied receipts', amount: customer.unappliedReceiptHalalas, color: 'text-emerald-700' },
                  { labelAr: 'مستحق الفواتير المفتوحة والرصيد الافتتاحي', labelEn: 'Open invoices and opening balance', amount: customer.outstandingHalalas,
                    color: customer.outstandingHalalas > 0 ? 'text-red-700' : 'text-emerald-700' },
                  { labelAr: 'رصيد دائن قابل للاسترداد', labelEn: 'Refundable customer credit', amount: customer.refundableCreditHalalas, color: 'text-emerald-700' },
                  { labelAr: 'صافي رصيد الكشف', labelEn: 'Net statement balance', amount: customer.netBalanceHalalas,
                    color: customer.netBalanceHalalas > 0 ? 'text-red-700' : 'text-emerald-700' },
                ].filter(s => s.labelEn !== 'Unapplied receipts' || s.amount !== 0).map(s => (
                  <div key={s.labelEn} className="bg-white px-4 py-3 text-center">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      {isAr ? s.labelAr : s.labelEn}
                    </p>
                    <p className={cn('text-sm font-extrabold tabular-nums mt-0.5', s.color)}>
                      {formatCurrency(s.amount, fmtLoc)}
                    </p>
                  </div>
                ))}
              </div>

              {/* Table */}
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="bg-slate-50 border-b border-surface-border">
                      <th className="text-start ps-5 pe-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                        {isAr ? 'التاريخ' : 'Date'}
                      </th>
                      <th className="text-start px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                        {isAr ? 'البيان' : 'Description'}
                      </th>
                      <th className="text-start px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider hidden md:table-cell">
                        {isAr ? 'المرجع' : 'Reference'}
                      </th>
                      <th className="text-end px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                        {isAr ? 'مدين' : 'Debit'}
                      </th>
                      <th className="text-end px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                        {isAr ? 'دائن' : 'Credit'}
                      </th>
                      <th className="text-end pe-5 px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                        {isAr ? 'الرصيد' : 'Balance'}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-border">
                    {displayedEntries.map(entry => {
                      const m = ENTRY_META[entry.type];
                      return (
                        <tr
                          key={entry.id}
                          className={cn(
                            'hover:bg-slate-50/40 transition-colors',
                            entry.type === 'invoice' && 'bg-red-50/20',
                            entry.type === 'payment' && 'bg-emerald-50/10',
                          )}
                        >
                          <td className="ps-5 pe-3 py-3.5">
                            <span className="text-xs text-slate-500">{entry.id === 'opening' ? '—' : formatDate(entry.date, fmtLoc)}</span>
                          </td>
                          <td className="px-3 py-3.5">
                            <p className="text-sm font-medium text-slate-800">
                              {isAr ? entry.descAr : entry.descEn}
                            </p>
                            <span className={cn('text-[11px] font-semibold', m.color)}>
                              {isAr ? m.ar : m.en}
                            </span>
                          </td>
                          <td className="px-3 py-3.5 hidden md:table-cell">
                            <span className="text-xs font-mono text-slate-400">{entry.reference}</span>
                          </td>
                          <td className="px-3 py-3.5 text-end">
                            {entry.debitH > 0 ? (
                              <span className="text-sm font-mono tabular-nums text-red-600 font-semibold">
                                {formatCurrency(entry.debitH, fmtLoc)}
                              </span>
                            ) : (
                              <span className="text-slate-200">—</span>
                            )}
                          </td>
                          <td className="px-3 py-3.5 text-end">
                            {entry.creditH > 0 ? (
                              <span className="text-sm font-mono tabular-nums text-emerald-600 font-semibold">
                                {formatCurrency(entry.creditH, fmtLoc)}
                              </span>
                            ) : (
                              <span className="text-slate-200">—</span>
                            )}
                          </td>
                          <td className="pe-5 px-3 py-3.5 text-end">
                            <span className={cn(
                              'text-sm font-bold tabular-nums font-mono',
                              entry.balance > 0 ? 'text-red-700' : entry.balance < 0 ? 'text-emerald-700' : 'text-slate-400',
                            )}>
                              {entry.balance !== 0 ? formatCurrency(Math.abs(entry.balance), fmtLoc) : '—'}
                              {entry.balance > 0 && (
                                <span className="text-[9px] ms-0.5 text-red-400">{' '}{isAr ? 'مدين' : 'DR'}</span>
                              )}
                              {entry.balance < 0 && (
                                <span className="text-[9px] ms-0.5 text-emerald-400">{' '}{isAr ? 'دائن' : 'CR'}</span>
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {enriched.length > 8 && (
                <div className="px-5 py-3 border-t border-surface-border">
                  <button
                    onClick={() => setShowFullStatement(v => !v)}
                    className="flex items-center gap-1.5 text-sm font-semibold text-brand-600 hover:text-brand-700 transition-colors"
                  >
                    <ChevronDown size={15} className={cn('transition-transform', showFullStatement && 'rotate-180')} />
                    {showFullStatement
                      ? (isAr ? 'عرض أقل' : 'Show less')
                      : (isAr ? `عرض الحركات المحمّلة (${enriched.length} حركة)` : `Show loaded entries (${enriched.length} entries)`)}
                  </button>
                </div>
              )}
            </Card>
          )}
        </div>}
      </div>
    </div>
  );
}
