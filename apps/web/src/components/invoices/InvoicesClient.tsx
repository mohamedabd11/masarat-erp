'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { onDataChange } from '@/lib/data-refresh';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import type { Invoice } from '@/lib/schema';
import { Card } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { InvoiceStatusBadge } from '@/components/ui/StatusBadge';
import { formatCurrency, formatDate, formatCount } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { downloadCSV } from '@/lib/csv-download';
import {
  FileText, Search, X, Download, Printer, TrendingUp,
  CheckCircle2, Clock, AlertCircle, AlertTriangle, ChevronRight, Plus,
} from 'lucide-react';
import { CreateDirectInvoiceModal } from './CreateDirectInvoiceModal';
import {
  invoiceOutstanding,
  isCreditNote,
  isReceivableInvoice,
  signedInvoiceTotal,
  summarizeInvoiceDocuments,
} from '@/lib/invoice-presentation';

type StatusFilter = 'all' | 'issued' | 'partial' | 'paid' | 'overdue' | 'other';
interface InvoicesClientProps { locale: string }
interface InvoiceSummary {
  totalInvoiced: number;
  totalCollected: number;
  totalOutstanding: number;
  refundableCreditHalalas: number;
}

export function InvoicesClient({ locale }: InvoicesClientProps) {
  const isAr      = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const { user }  = useAuth();

  const [invoices,    setInvoices]    = useState<Invoice[]>([]);
  const [loading,     setLoading]     = useState(true);
  const [search,      setSearch]      = useState('');
  const [filter,      setFilter]      = useState<StatusFilter>('all');
  const [showCreate,  setShowCreate]  = useState(false);
  const [summary,     setSummary]     = useState<InvoiceSummary | null>(null);
  const [loadError,   setLoadError]   = useState(false);
  const [reloadKey,   setReloadKey]   = useState(0);
  useEffect(() => onDataChange('finance', () => setReloadKey(key => key + 1)), []);

  useEffect(() => {
    if (!user?.agencyId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    apiFetch<{ invoices: Invoice[]; summary?: InvoiceSummary }>('/api/invoices', { cache: 'no-store' })
      .then(d => { if (!cancelled) { setInvoices(d.invoices); setSummary(d.summary ?? null); } })
      .catch(() => { if (!cancelled) setLoadError(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user?.agencyId, reloadKey]);

  const now = Date.now();

  function isOverdue(inv: Invoice) {
    if (!isReceivableInvoice(inv)) return false;
    if (!inv.issueDate) return false;
    const issued = new Date(inv.issueDate).getTime();
    return (now - issued) > 30 * 86_400_000;
  }

  const fallbackSummary = summarizeInvoiceDocuments(invoices);
  const totalRevenue  = summary?.totalInvoiced    ?? fallbackSummary.totalInvoiced;
  const totalPaid     = summary?.totalCollected   ?? invoices.reduce((s, i) => s + i.paidHalalas, 0);
  const totalDue      = summary?.totalOutstanding ?? fallbackSummary.totalOutstanding;
  const customerCredit = summary?.refundableCreditHalalas ?? 0;

  function category(inv: Invoice): Exclude<StatusFilter, 'all'> {
    if (isCreditNote(inv)) return 'other';
    if (inv.status === 'overdue' || isOverdue(inv)) return 'overdue';
    if (inv.status === 'issued' || inv.status === 'partial' || inv.status === 'paid') return inv.status;
    return 'other';
  }
  const overdueCount = invoices.filter(inv => category(inv) === 'overdue').length;
  const query = search.trim().toLowerCase();
  const filtered = invoices.filter(inv => {
    const name = isAr ? (inv.buyerNameAr ?? '') : (inv.buyerNameEn ?? inv.buyerNameAr ?? '');
    return (filter === 'all' || category(inv) === filter) &&
      (!query || inv.invoiceNumber.toLowerCase().includes(query) || name.toLowerCase().includes(query));
  });

  const STATUS_TABS: { key: StatusFilter; ar: string; en: string }[] = [
    { key: 'all',     ar: 'الكل',      en: 'All' },
    { key: 'issued',  ar: 'غير مدفوع', en: 'Unpaid' },
    { key: 'partial', ar: 'دفع جزئي',  en: 'Partial' },
    { key: 'paid',    ar: 'مدفوع',     en: 'Paid' },
    { key: 'overdue', ar: 'متأخر',     en: 'Overdue' },
    { key: 'other',   ar: 'إشعارات وحالات أخرى', en: 'Notes and other statuses' },
  ];

  function handleExport() {
    const header = isAr
      ? ['رقم الفاتورة', 'العميل', 'التاريخ', 'صافي المستند (ريال)', 'صافي المحصّل (ريال)', 'المتبقي (ريال)', 'الحالة']
      : ['Invoice number', 'Customer', 'Date', 'Net document (SAR)', 'Net collected (SAR)', 'Balance due (SAR)', 'Status'];
    const rows = filtered.map(inv => [
      inv.invoiceNumber,
      isAr ? (inv.buyerNameAr ?? '') : (inv.buyerNameEn ?? inv.buyerNameAr ?? ''),
      inv.issueDate,
      (signedInvoiceTotal(inv) / 100).toFixed(2),
      (inv.paidHalalas / 100).toFixed(2),
      (invoiceOutstanding(inv) / 100).toFixed(2),
      inv.status,
    ]);
    downloadCSV([header, ...rows], `invoices-${new Date().toISOString().slice(0, 10)}.csv`);
  }

  if (loading) return <div className="flex items-center justify-center py-24"><Spinner size="lg" /></div>;

  if (loadError) {
    return (
      <Card>
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <AlertCircle size={42} className="mb-4 text-red-500" />
          <h2 className="text-lg font-bold text-slate-900">
            {isAr ? 'تعذّر تحميل الفواتير' : 'Could not load invoices'}
          </h2>
          <p className="mt-1 max-w-md text-sm text-slate-500">
            {isAr ? 'لم تُعرض أرقام بديلة حتى لا تبدو البيانات المالية خالية بالخطأ.' : 'No fallback totals are shown, so financial data is not mistaken for an empty account.'}
          </p>
          <button
            type="button"
            onClick={() => setReloadKey(key => key + 1)}
            className="mt-5 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-700"
          >
            {isAr ? 'إعادة المحاولة' : 'Try again'}
          </button>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-5">

      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-slate-900">{isAr ? 'الفواتير' : 'Invoices'}</h1>
          <p className="text-slate-500 text-sm mt-0.5">{isAr ? 'إدارة فواتير العملاء وتتبع المدفوعات' : 'Manage customer invoices and track payments'}</p>
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 text-white text-sm font-semibold transition-colors shadow-sm"
        >
          <Plus size={16} strokeWidth={2.5} />
          {isAr ? 'إنشاء فاتورة' : 'New Invoice'}
        </button>
        <button onClick={handleExport} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-600 hover:bg-slate-50 transition-colors font-medium">
          <Download size={14} />
          {isAr ? 'تصدير CSV' : 'Export CSV'}
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
        {[
          { icon: TrendingUp,    bg: 'bg-brand-50',   color: 'text-brand-600',   accent: 'border-brand-500',   label: isAr ? 'صافي الفواتير بعد الإشعارات' : 'Net invoiced after credit notes', value: formatCurrency(totalRevenue, fmtLocale) },
          { icon: CheckCircle2,  bg: 'bg-emerald-50', color: 'text-emerald-600', accent: 'border-emerald-500', label: isAr ? 'صافي المحصّل بعد الاسترداد' : 'Net collected after refunds', value: formatCurrency(totalPaid, fmtLocale) },
          { icon: Clock,         bg: 'bg-amber-50',   color: 'text-amber-600',   accent: 'border-amber-500',   label: isAr ? 'مستحق التحصيل' : 'Outstanding',        value: formatCurrency(totalDue, fmtLocale) },
          { icon: CheckCircle2,  bg: 'bg-emerald-50', color: 'text-emerald-600', accent: 'border-emerald-500', label: isAr ? 'رصيد دائن قابل للاسترداد' : 'Refundable customer credit', value: formatCurrency(customerCredit, fmtLocale) },
          { icon: AlertTriangle, bg: 'bg-red-50',     color: 'text-red-600',     accent: 'border-red-500',     label: isAr ? 'متأخرة في الصفحة الحالية' : 'Overdue on this page', value: formatCount(overdueCount, fmtLocale) },
        ].map(k => (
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
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex gap-1 overflow-x-auto pb-px flex-1">
          {STATUS_TABS.map(tab => {
            const count = tab.key === 'all' ? invoices.length : invoices.filter(inv => category(inv) === tab.key).length;
            return (
              <button key={tab.key} onClick={() => setFilter(tab.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors',
                  filter === tab.key ? 'bg-brand-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50',
                  tab.key === 'overdue' && filter !== 'overdue' && count > 0 && 'border-red-200 text-red-600',
                )}>
                {tab.key === 'overdue' && filter !== 'overdue' && count > 0 && <AlertCircle size={12} />}
                {isAr ? tab.ar : tab.en}
                <span className={cn('text-[11px] font-bold px-1.5 py-0.5 rounded-full',
                  filter === tab.key ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500')}>{count}</span>
              </button>
            );
          })}
        </div>
        <div className="relative flex-shrink-0">
          <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
          <input aria-label={isAr ? "البحث في الفواتير" : "Search invoices"} type="search" value={search} onChange={e => setSearch(e.target.value)}
            placeholder={isAr ? 'ابحث بالاسم أو رقم الفاتورة...' : 'Search by name or invoice #...'}
            className="rounded-xl border border-slate-200 bg-white ps-9 pe-9 py-2.5 text-sm w-64 focus:outline-none focus:ring-2 focus:ring-brand-500" />
          {search && <button aria-label={isAr ? 'مسح البحث' : 'Clear search'} onClick={() => setSearch('')} className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><X size={13} /></button>}
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState icon={<FileText size={48} />}
          title={search || filter !== 'all' ? (isAr ? 'لا توجد نتائج' : 'No results') : (isAr ? 'لا توجد فواتير بعد' : 'No invoices yet')}
          description={search || filter !== 'all' ? (isAr ? 'غيّر البحث أو الحالة لعرض نتائج أخرى.' : 'Change the search or status to see other results.') : (isAr ? 'أنشئ فاتورة مستقلة من زر إنشاء فاتورة، أو أصدر فاتورة لحجز مؤكد.' : 'Use New invoice for a standalone invoice, or issue one for a confirmed booking.') } />
      ) : (
        <Card padding="none">

          {/* Mobile */}
          <div className="sm:hidden divide-y divide-surface-border">
            {filtered.map(inv => {
              const customerName = isAr ? (inv.buyerNameAr ?? '') : (inv.buyerNameEn ?? inv.buyerNameAr ?? '');
              const balance   = invoiceOutstanding(inv);
              const overdue   = isOverdue(inv);
              const isCN      = isCreditNote(inv);
              const displayTotal = signedInvoiceTotal(inv);

              return (
                <Link key={inv.id} href={`/${locale}/invoices/${inv.id}`}
                  className={cn('flex flex-col gap-2 px-4 py-3.5 hover:bg-slate-50 transition-colors', overdue && 'bg-red-50/40')}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                      <span className="font-mono text-xs font-bold text-brand-700">{inv.invoiceNumber}</span>
                      {isCN && <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-semibold">{isAr ? 'إشعار دائن' : 'CN'}</span>}
                      {overdue && <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-0.5"><AlertTriangle size={9} />{isAr ? 'متأخر' : 'Overdue'}</span>}
                    </div>
                    <InvoiceStatusBadge status={inv.status} locale={locale} />
                  </div>
                  <p className="text-sm font-semibold text-slate-900 truncate">{customerName || '—'}</p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-400">{formatDate(inv.issueDate, fmtLocale)}</span>
                    <div className="flex items-center gap-2">
                      {balance > 0 && <span className="text-xs font-semibold text-red-600">{isAr ? 'متبقي ' : 'Due '}{formatCurrency(balance, fmtLocale)}</span>}
                      <span className={cn('text-sm font-bold tabular-nums', isCN ? 'text-amber-700' : 'text-slate-900')}>{formatCurrency(displayTotal, fmtLocale)}</span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>

          {/* Desktop */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-surface-border bg-slate-50/60">
                  <th className="text-start ps-6 pe-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'رقم الفاتورة' : 'Invoice #'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'العميل' : 'Customer'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden sm:table-cell">{isAr ? 'تاريخ الإصدار' : 'Issue Date'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'الحالة' : 'Status'}</th>
                  <th className="text-end px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'الإجمالي' : 'Total'}</th>
                  <th className="text-end pe-5 px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden lg:table-cell">{isAr ? 'المتبقي' : 'Balance'}</th>
                  <th className="w-20 pe-5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border">
                {filtered.map(inv => {
                  const customerName = isAr ? (inv.buyerNameAr ?? '') : (inv.buyerNameEn ?? inv.buyerNameAr ?? '');
                  const balance   = invoiceOutstanding(inv);
                  const overdue   = isOverdue(inv);
                  const isCN      = isCreditNote(inv);
                  const displayTotal = signedInvoiceTotal(inv);

                  return (
                    <tr key={inv.id} className={cn('hover:bg-slate-50/60 transition-colors group', overdue && 'bg-red-50/30')}>
                      <td className="ps-6 pe-3 py-4">
                        <Link href={`/${locale}/invoices/${inv.id}`} className="font-mono text-sm font-bold text-brand-700 hover:underline">{inv.invoiceNumber}</Link>
                        {isCN && <span className="ms-2 text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-semibold">{isAr ? 'إشعار دائن' : 'Credit Note'}</span>}
                        {overdue && <span className="ms-2 text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-0.5"><AlertTriangle size={9} />{isAr ? 'متأخر' : 'Overdue'}</span>}
                      </td>
                      <td className="px-3 py-4"><p className="text-sm font-semibold text-slate-900">{customerName || '—'}</p></td>
                      <td className="px-3 py-4 hidden sm:table-cell">
                        <span className="text-sm text-slate-500">{formatDate(inv.issueDate, fmtLocale)}</span>
                      </td>
                      <td className="px-3 py-4"><InvoiceStatusBadge status={inv.status} locale={locale} /></td>
                      <td className="px-3 py-4 text-end">
                        <span className={cn('text-sm font-bold tabular-nums', isCN ? 'text-amber-700' : 'text-slate-900')}>{formatCurrency(displayTotal, fmtLocale)}</span>
                      </td>
                      <td className="pe-5 px-3 py-4 text-end hidden lg:table-cell">
                        {balance > 0
                          ? <span className="text-sm font-bold tabular-nums text-red-600">{formatCurrency(balance, fmtLocale)}</span>
                          : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="pe-5 px-3 py-4">
                        <div className="flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Link aria-label={`${isAr ? 'طباعة' : 'Print'} ${inv.invoiceNumber}`} href={`/${locale}/invoices/${inv.id}/print`}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors"><Printer size={14} /></Link>
                          <Link aria-label={`${isAr ? 'تفاصيل' : 'Details'} ${inv.invoiceNumber}`} href={`/${locale}/invoices/${inv.id}`}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors"><ChevronRight size={14} /></Link>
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
              {isAr ? `${formatCount(filtered.length, fmtLocale)} فاتورة` : `${filtered.length} invoices`}
            </span>
          </div>
        </Card>
      )}

      {showCreate && (
        <CreateDirectInvoiceModal
          onClose={() => setShowCreate(false)}
          onSuccess={() => {
            setShowCreate(false);
          }}
        />
      )}
    </div>
  );
}
