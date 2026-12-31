'use client';

import { MetricInfo, ReconciliationDetails } from '@/components/ui/ReportDisclosure';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { useEffect, useState, useMemo } from 'react';
import { useFirestoreBookings, type BookingListItem } from '@/hooks/useFirestoreBookings';
import { useAuth } from '@masarat/firebase';
import { onDataChange } from '@/lib/data-refresh';
import { retryRead } from '@/lib/retry-read';
import { apiFetch } from '@/lib/api-client';
import type { AgingBuckets } from '@/lib/ar-aging';
import { collectibleBalance, invoiceSettlementStatus } from '@/lib/invoice-presentation';
import { Card } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { MobileList, MobileListItem, MobileItemHeader, MobileItemFooter } from '@/components/ui/MobileList';
import { formatCurrency, formatDate, formatCount } from '@/lib/utils';
import { cn } from '@/lib/utils';
import {
  Receipt, Search, X, CheckCircle2, Clock, AlertCircle,
  Wallet, TrendingUp, BarChart3, ArrowRight,
} from 'lucide-react';
import Link from 'next/link';

interface PaymentsClientProps { locale: string }
type PaymentFilter = 'all' | 'unpaid' | 'partial' | 'paid' | 'settled' | 'refunded';
interface CollectionSummary { netCollected: number; invoiceCollected?: number; unallocatedCollected?: number; outstanding: number; aging: AgingBuckets; asOf: string }

function paymentAmounts(b: BookingListItem) {
  const total = b.invoiceTotalHalalas ?? b.totalPriceHalalas;
  const paid = b.invoicePaidHalalas ?? b.paidHalalas;
  const credited = b.invoiceCreditedHalalas ?? 0;
  return { total, paid, credited, due: collectibleBalance({ totalHalalas: total, paidHalalas: paid, creditedHalalas: credited }) };
}

function paymentStatus(b: BookingListItem): string {
  const { total, paid, credited } = paymentAmounts(b);
  const status = invoiceSettlementStatus({
    status: b.invoiceStatus ?? b.status,
    totalHalalas: total,
    paidHalalas: paid,
    creditedHalalas: credited,
  }, b.status === 'cancelled' || b.status === 'refunded' || b.invoiceStatus === 'refunded');
  return status === 'fully_paid' ? 'paid' : status;
}

function PaymentStatusBadge({ status, isAr }: { status: string; isAr: boolean }) {
  const map: Record<string, { ar: string; en: string; cls: string; icon: typeof AlertCircle }> = {
    unpaid:  { ar: 'غير مدفوع', en: 'Unpaid',   cls: 'bg-red-100 text-red-700',        icon: AlertCircle },
    partial: { ar: 'دفع جزئي',  en: 'Partial',  cls: 'bg-amber-100 text-amber-700',     icon: Clock },
    paid:    { ar: 'مكتمل',     en: 'Paid',     cls: 'bg-emerald-100 text-emerald-700', icon: CheckCircle2 },
    settled: { ar: 'تمت التسوية', en: 'Settled', cls: 'bg-purple-100 text-purple-700', icon: CheckCircle2 },
    refunded:{ ar: 'مسترد',     en: 'Refunded', cls: 'bg-purple-100 text-purple-700',    icon: Clock },
  };
  const m = map[status] ?? { ar: status, en: status, cls: 'bg-slate-100 text-slate-600', icon: Clock };
  const Icon = m.icon;
  return (
    <span className={cn('inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold', m.cls)}>
      <Icon size={12} />
      {isAr ? m.ar : m.en}
    </span>
  );
}

export function PaymentsClient({ locale }: PaymentsClientProps) {
  const isAr      = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';

  const { canAccess, isLoading } = useSubscription();
  const showBookingList = !isLoading && canAccess('bookings');
  const { bookings, loading, error, refresh } = useFirestoreBookings({ pageSize: 200, enabled: showBookingList });
  const { user } = useAuth();
  const [filter, setFilter] = useState<PaymentFilter>('all');
  const [search, setSearch] = useState('');
  const [financial, setFinancial] = useState<{ agencyId: string; summary: CollectionSummary | null; failed: boolean } | null>(null);
  const current = financial?.agencyId === user?.agencyId ? financial : null;
  const summary = current?.summary ?? null;

  const maySeeVouchers = !isLoading && canAccess('receipt_vouchers');
  const [vouchers, setVouchers] = useState<{ id: string; voucherNumber: string; customerName: string; amountHalalas: number; isRefund: boolean }[]>([]);
  const [reload, setReload] = useState(0);

  useEffect(() => onDataChange('finance', () => {
    refresh();
    setReload(value => value + 1);
  }), [refresh]);

  useEffect(() => {
    if (!user?.agencyId) return;
    let cancelled = false;
    const controller = new AbortController();
    const agencyId = user.agencyId;
    setFinancial(null);
    retryRead(() => apiFetch<{ summary: CollectionSummary }>('/api/payments?limit=1', { cache: 'no-store', signal: controller.signal }), controller.signal)
      .then(({ summary: next }) => {
        const buckets = next?.aging && [next.aging.current,next.aging.days1to30,next.aging.days31to60,next.aging.days61to90,next.aging.days91plus];
        if (!buckets || !Number.isSafeInteger(next.netCollected) || !Number.isSafeInteger(next.outstanding) ||
            buckets.some(value => !Number.isSafeInteger(value) || value < 0) ||
            buckets.reduce((sum,value) => sum + value,0) !== next.outstanding ||
            next.aging.totalOutstanding !== next.outstanding || !/^\d{4}-\d{2}-\d{2}$/.test(next.asOf)) {
          throw new Error('Invalid collection summary');
        }
        if (!cancelled) setFinancial({ agencyId, summary: next, failed: false });
      })
      .catch(() => { if (!cancelled) setFinancial({ agencyId, summary: null, failed: true }); });
    return () => { cancelled = true; controller.abort(); };
  }, [user?.agencyId, reload]);

  useEffect(() => {
    if (!user?.agencyId || !maySeeVouchers) return;
    const controller = new AbortController();
    apiFetch<{ vouchers: typeof vouchers }>('/api/receipts?view=register&limit=8', { signal: controller.signal, cache: 'no-store' })
      .then(data => { if (!controller.signal.aborted) setVouchers(data.vouchers); })
      .catch(() => { if (!controller.signal.aborted) setVouchers([]); });
    return () => controller.abort();
  }, [user?.agencyId, maySeeVouchers, reload]);

  const totalPaid = summary?.netCollected ?? 0;
  const totalDue = summary?.outstanding ?? 0;
  const invoiceCollected = summary?.invoiceCollected ?? totalPaid;
  const collectionRate = (invoiceCollected + totalDue) > 0 ? Math.round((invoiceCollected / (invoiceCollected + totalDue)) * 100) : 0;

  const aging = summary ? [summary.aging.current,summary.aging.days1to30,summary.aging.days31to60,summary.aging.days61to90,summary.aging.days91plus] : [];

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return bookings.filter(b => {
      const status = paymentStatus(b);
      const matchFilter = filter === 'all' || status === filter;
      const name = isAr ? (b.customerNameAr ?? '') : (b.customerNameEn ?? b.customerNameAr ?? '');
      const matchSearch = !q || name.toLowerCase().includes(q) || b.bookingNumber.toLowerCase().includes(q);
      return matchFilter && matchSearch;
    });
  }, [bookings, filter, search, isAr]);

  const FILTERS: { key: PaymentFilter; ar: string; en: string }[] = [
    { key: 'all',     ar: 'الكل',      en: 'All' },
    { key: 'unpaid',  ar: 'غير مدفوع', en: 'Unpaid' },
    { key: 'partial', ar: 'دفع جزئي',  en: 'Partial' },
    { key: 'paid',    ar: 'مكتمل',     en: 'Paid' },
    { key: 'settled', ar: 'تمت التسوية', en: 'Settled' },
    { key: 'refunded',ar: 'مسترد',     en: 'Refunded' },
  ];

  if (loading) return <div className="flex items-center justify-center py-24"><Spinner size="lg" /></div>;
  if (error)   return <div className="py-8 text-center text-sm text-red-600">{error}</div>;

  return (
    <div className="space-y-5">

      <div>
        <h1 className="text-2xl font-bold text-slate-900">{isAr ? 'المدفوعات والتحصيل' : 'Payments & Collections'}</h1>
        <p className="text-slate-500 text-sm mt-0.5">{isAr ? 'متابعة المدفوعات والمستحقات وأعمار الذمم المدينة للفواتير المفتوحة' : 'Track payments, outstanding balances, and aging report'}</p>
        {canAccess('invoices') && <Link href={`/${locale}/invoices`} className="mt-2 inline-block text-sm text-brand-700 underline">{isAr ? 'عرض الفواتير وتسجيل تحصيل' : 'View invoices and record collection'}</Link>}
      </div>

      {!summary && <Card>
        <p role={current?.failed ? 'alert' : 'status'} className="text-sm">
          {current?.failed ? (isAr ? 'تعذر تحميل أرصدة الفواتير والتقادم. أعد المحاولة.' : 'Could not load invoice balances and aging. Try again.')
            : (isAr ? 'جارٍ تحميل أرصدة الفواتير والتقادم…' : 'Loading invoice balances and aging…')}
        </p>
        {current?.failed && <button type="button" className="mt-2 text-sm text-brand-700 underline" onClick={() => setReload(value => value + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</button>}
      </Card>}
      {summary && <div className={cn('grid grid-cols-1 gap-4 sm:grid-cols-2', showBookingList ? 'xl:grid-cols-4' : 'xl:grid-cols-3')}>
        {[
          { icon: Wallet,     bg: 'bg-emerald-50', color: 'text-emerald-600', accent: 'border-emerald-500', label: isAr ? 'صافي المحصّل' : 'Net Collected',   value: formatCurrency(totalPaid,  fmtLocale) },
          { icon: AlertCircle,bg: 'bg-red-50',     color: 'text-red-600',     accent: 'border-red-500',     label: isAr ? 'إجمالي المستحق' : 'Total Outstanding', value: formatCurrency(totalDue,   fmtLocale) },
          { icon: TrendingUp, bg: 'bg-brand-50',   color: 'text-brand-600',   accent: 'border-brand-500',   label: isAr ? 'نسبة تحصيل الفواتير' : 'Invoice Collection Rate',    value: `${collectionRate}%` },
          { icon: BarChart3,  bg: 'bg-amber-50',   color: 'text-amber-600',   accent: 'border-amber-500',   label: isAr ? 'حجوزات بدفع جزئي' : 'Bookings with partial payments',       value: formatCount(bookings.filter(b => paymentStatus(b) === 'partial').length, fmtLocale) },
        ].filter(k => showBookingList || k.icon !== BarChart3).map(k => (
          <div key={k.label} className={cn('bg-white rounded-xl border border-slate-200 shadow-sm p-4 border-s-4', k.accent)}>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400 mb-1">{k.label}</p>
                <p className="text-xl font-extrabold text-slate-900 tabular-nums">{k.value}</p>
              </div>
              <div className={cn('p-2.5 rounded-xl', k.bg)}>
                <k.icon size={18} className={k.color} strokeWidth={2} />
              </div>
            </div>
          </div>
        ))}
      </div>}

      <MetricInfo isAr={isAr}><p className="text-xs text-slate-600">{isAr ? 'نسبة التحصيل = صافي تحصيل الفواتير ÷ (صافي التحصيل + مستحق الفواتير). أعداد الحالات تخص الحجوزات؛ الإجماليات تشمل الفواتير المستقلة.' : 'Collection rate = net invoice collections ÷ (net collections + invoice outstanding). Status counts refer to bookings; totals also include standalone invoices.'}</p></MetricInfo>
      {summary && Number.isFinite(summary.invoiceCollected) && Number.isFinite(summary.unallocatedCollected) && <ReconciliationDetails isAr={isAr} summary={isAr ? 'مطابقة التحصيل' : 'Collection reconciliation'}>
        <h2 className="text-sm font-bold">{isAr ? 'مطابقة المحصّل' : 'Collection reconciliation'}</h2>
        <p className="mt-2 text-sm text-slate-600">
          {isAr ? 'صافي تحصيل الفواتير بعد الاستردادات' : 'Net invoice collections after refunds'}: {formatCurrency(summary.invoiceCollected!, fmtLocale)}
          {' · '}{isAr ? 'سندات ودفعات غير مرتبطة بفواتير' : 'Receipts and payments not allocated to invoices'}: {formatCurrency(summary.unallocatedCollected!, fmtLocale)}
          {' · '}{isAr ? 'الإجمالي' : 'Total'}: {formatCurrency(totalPaid, fmtLocale)}
        </p>
        <p className="mt-1 text-xs text-slate-500">{isAr
          ? 'صفحة الفواتير تعرض الجزء المرتبط بالفواتير فقط. الأرصدة الافتتاحية ليست تحصيلاً نقدياً ولا تدخل هذه المطابقة.'
          : 'The invoices page shows only the invoice allocation. Opening balances are not cash collections and are excluded from this reconciliation.'}</p>
      </ReconciliationDetails>}

      {maySeeVouchers && vouchers.length > 0 && <Card>
        <div className="mb-3 flex justify-between gap-2">
          <h2 className="text-sm font-bold">{isAr ? 'آخر سندات التحصيل والاسترداد' : 'Recent collections and refunds'}</h2>
          <Link href={`/${locale}/receipt-vouchers`} className="text-sm text-brand-700">{isAr ? 'عرض السندات' : 'View vouchers'}</Link>
        </div>
        <ul className="divide-y divide-slate-100">
          {vouchers.map(voucher => <li key={voucher.id}>
            <Link href={`/${locale}/payments/${voucher.id}`} className="flex items-center justify-between gap-2 py-2 text-sm">
              <span><bdi>{voucher.voucherNumber}</bdi> · {voucher.customerName}</span>
              <bdi className={voucher.isRefund ? 'text-red-700' : 'text-emerald-700'}>
                {formatCurrency(voucher.isRefund ? -voucher.amountHalalas : voucher.amountHalalas, fmtLocale)}
              </bdi>
            </Link>
          </li>)}
        </ul>
      </Card>}

      {summary && <Card>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-bold text-slate-900">{isAr ? 'أعمار الذمم المدينة — الفواتير المفتوحة' : 'Receivables aging — open invoices'}</h2>
          <span className="text-xs text-slate-500">{isAr ? 'الفواتير المستحقة فقط · كما في ' : 'Outstanding invoices only · as of '}{summary.asOf}</span>
        </div>
        <MetricInfo isAr={isAr} label={isAr ? 'نطاق الأعمار' : 'Aging scope'}><p>{isAr ? 'توزيع مستحق الفواتير المفتوحة حسب عمر الاستحقاق؛ يفصل الحالي عن 1–30 يومًا. تقرير أعمار الذمم يجمعهما، ويعرض مطابقة الافتتاحيات والودائع مع الأستاذ بشكل مستقل.' : 'Outstanding open invoices by due age; current and 1–30 days are separate here. The receivables report combines them and separately reconciles opening balances and deposits to the ledger.'}</p></MetricInfo>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          {[
            { label: isAr ? 'حالي' : 'Current',      amount: aging[0], color: 'bg-emerald-500', textColor: 'text-emerald-700', bg: 'bg-emerald-50' },
            { label: isAr ? '1–30 يوم' : '1–30 days', amount: aging[1], color: 'bg-amber-400',   textColor: 'text-amber-700',   bg: 'bg-amber-50' },
            { label: isAr ? '31–60 يوم' : '31–60d',   amount: aging[2], color: 'bg-orange-500',  textColor: 'text-orange-700',  bg: 'bg-orange-50' },
            { label: isAr ? '61–90 يوم' : '61–90d',   amount: aging[3], color: 'bg-red-500',     textColor: 'text-red-700',     bg: 'bg-red-50' },
            { label: isAr ? '90+ يوم' : '90+ days',   amount: aging[4], color: 'bg-red-800',     textColor: 'text-red-900',     bg: 'bg-red-100' },
          ].map((bucket, i) => (
            <div key={i} className={cn('rounded-xl p-3 border border-slate-200', bucket.bg)}>
              <p className="text-[11px] font-bold text-slate-500 mb-1">{bucket.label}</p>
              <p className={cn('text-sm font-black tabular-nums', bucket.textColor)}>
                {formatCurrency(bucket.amount ?? 0, fmtLocale)}
              </p>
              <div className="mt-2 h-1.5 bg-white/60 rounded-full overflow-hidden">
                <div className={cn('h-full rounded-full', bucket.color)}
                  style={{ width: totalDue > 0 ? `${Math.min(100, Math.round(((bucket.amount ?? 0) / totalDue) * 100))}%` : '0%' }} />
              </div>
            </div>
          ))}
        </div>
      </Card>}

      {showBookingList && <>
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex gap-1 flex-1">
          {FILTERS.map(f => {
            const count = f.key === 'all' ? bookings.length : bookings.filter(b => paymentStatus(b) === f.key).length;
            return (
              <button key={f.key} onClick={() => setFilter(f.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium transition-colors',
                  filter === f.key ? 'bg-brand-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50',
                )}>
                {isAr ? f.ar : f.en}
                <span className={cn('text-[11px] font-bold px-1.5 py-0.5 rounded-full',
                  filter === f.key ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500')}>{count}</span>
              </button>
            );
          })}
        </div>
        <div className="relative">
          <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
          <input type="text" value={search} onChange={e => setSearch(e.target.value)}
            placeholder={isAr ? 'ابحث...' : 'Search...'}
            className="rounded-xl border border-slate-200 bg-white ps-9 pe-9 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 w-56" />
          {search && <button aria-label={isAr ? 'مسح البحث' : 'Clear search'} onClick={() => setSearch('')} className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><X size={13} /></button>}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={<Receipt size={48} />}
          title={search || filter !== 'all' ? (isAr ? 'لا توجد نتائج' : 'No results') : (isAr ? 'لا توجد خدمات للمتابعة بعد' : 'No services to track yet')}
          description={search || filter !== 'all' ? (isAr ? 'جرب تغيير الفلتر أو البحث' : 'Try changing your search or filter') : (isAr ? 'ستظهر الخدمات هنا بعد إضافتها؛ تظهر أرصدة الفواتير المستقلة في الملخص وقائمة الفواتير.' : 'Services appear here once added; standalone invoice balances are in the summary and invoice list.') } />
      ) : (
        <Card padding="none">
          {/* Mobile cards */}
          <MobileList>
            {filtered.map(b => {
              const name    = isAr ? (b.customerNameAr ?? '') : (b.customerNameEn ?? b.customerNameAr ?? '');
              const { paid: paidAmt, credited, due: dueAmt } = paymentAmounts(b);
              const displayedDue = b.status === 'cancelled' || b.status === 'refunded' ? 0 : dueAmt;
              const status  = paymentStatus(b);
              return (
                <MobileListItem key={b.id} href={`/${locale}/bookings/${b.id}`}>
                  <MobileItemHeader>
                    <span className="font-mono text-xs font-bold text-brand-700">{b.bookingNumber}</span>
                    <PaymentStatusBadge status={status} isAr={isAr} />
                  </MobileItemHeader>
                  <p className="text-sm font-semibold text-slate-900 truncate">{name || '—'}</p>
                  <MobileItemFooter>
                    <span className="text-xs text-slate-400">{formatDate(b.createdAt as unknown as string, fmtLocale)}</span>
                    <span className="inline-flex items-center gap-2">
                      {paidAmt > 0 && <span className="text-xs font-semibold tabular-nums text-emerald-700">{formatCurrency(paidAmt, fmtLocale)}</span>}
                      {credited > 0 && <span className="text-xs font-semibold tabular-nums text-purple-700">{isAr ? 'دائن ' : 'Credit '}{formatCurrency(credited, fmtLocale)}</span>}
                      {displayedDue > 0 && <span className="text-sm font-bold tabular-nums text-red-600">{isAr ? 'مستحق ' : 'Due '}{formatCurrency(displayedDue, fmtLocale)}</span>}
                    </span>
                  </MobileItemFooter>
                </MobileListItem>
              );
            })}
          </MobileList>

          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-surface-border bg-slate-50/60">
                  <th className="text-start ps-6 pe-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'رقم الحجز' : 'Booking #'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'العميل' : 'Customer'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden sm:table-cell">{isAr ? 'التاريخ' : 'Date'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'حالة الدفع' : 'Status'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden md:table-cell">{isAr ? 'تقدم التسوية' : 'Settlement progress'}</th>
                  <th className="text-end px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'المدفوع' : 'Paid'}</th>
                  <th className="text-end px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'إشعارات دائنة' : 'Credit Notes'}</th>
                  <th className="text-end pe-6 px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'المستحق' : 'Due'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border">
                {filtered.map(b => {
                  const name    = isAr ? (b.customerNameAr ?? '') : (b.customerNameEn ?? b.customerNameAr ?? '');
                  const { total, paid: paidAmt, credited, due } = paymentAmounts(b);
                  const dueAmt  = b.status === 'cancelled' || b.status === 'refunded' ? 0 : due;
                  const pct     = total > 0 ? Math.min(100, Math.round(((paidAmt + credited) / total) * 100)) : 0;
                  const status  = paymentStatus(b);

                  return (
                    <tr key={b.id} className="hover:bg-slate-50/60 transition-colors group">
                      <td className="ps-6 pe-3 py-4">
                        <Link href={`/${locale}/bookings/${b.id}`}
                          className="font-mono text-sm font-semibold text-brand-700 hover:underline">
                          {b.bookingNumber}
                        </Link>
                      </td>
                      <td className="px-3 py-4">
                        <p className="text-sm font-semibold text-slate-900">{name}</p>
                      </td>
                      <td className="px-3 py-4 hidden sm:table-cell">
                        <span className="text-sm text-slate-500">{formatDate(b.createdAt as unknown as string, fmtLocale)}</span>
                      </td>
                      <td className="px-3 py-4">
                        <PaymentStatusBadge status={status} isAr={isAr} />
                      </td>
                      <td className="px-3 py-4 hidden md:table-cell">
                        <div className="w-36">
                          <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                            <span>{pct}%</span>
                            <span>{formatCurrency(paidAmt + credited, fmtLocale)}</span>
                          </div>
                          <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                            <div className={cn('h-full rounded-full', pct === 100 ? 'bg-emerald-500' : 'bg-amber-400')}
                              style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-4 text-end">
                        <span className="text-sm font-semibold tabular-nums text-emerald-700">
                          {paidAmt > 0 ? formatCurrency(paidAmt, fmtLocale) : <span className="text-slate-300">—</span>}
                        </span>
                      </td>
                      <td className="px-3 py-4 text-end">
                        <span className="text-sm font-semibold tabular-nums text-purple-700">
                          {credited > 0 ? formatCurrency(credited, fmtLocale) : <span className="text-slate-300">—</span>}
                        </span>
                      </td>
                      <td className="pe-6 px-3 py-4 text-end">
                        <div className="flex items-center justify-end gap-2">
                          <span className={cn('text-sm font-bold tabular-nums', dueAmt > 0 ? 'text-red-600' : 'text-slate-300')}>
                            {dueAmt > 0 ? formatCurrency(dueAmt, fmtLocale) : '—'}
                          </span>
                          {dueAmt > 0 && (
                            <Link href={`/${locale}/bookings/${b.id}`}
                              className="opacity-0 group-hover:opacity-100 transition-opacity">
                              <ArrowRight size={13} className="text-brand-500" />
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-6 py-3 border-t border-surface-border">
            <span className="text-xs text-slate-400">
              {isAr ? `${formatCount(filtered.length, fmtLocale)} سجل` : `${filtered.length} records`}
            </span>
          </div>
        </Card>
      )}
      </>}
    </div>
  );
}
