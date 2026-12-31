'use client';
import { FinancialReportHeader } from '@/components/reports/FinancialReportHeader';

import { ReconciliationDetails } from '@/components/ui/ReportDisclosure';
import { useReportReadiness, type ReportReadyChange } from '@/hooks/useReportReadiness';
import { readReportAsOf, writeReportQuery } from '@/lib/report-location';
import { reportTitle, reportFileName } from '@/lib/report-catalog';
import { todayIsoDate } from '@/lib/report-dates';

import { useMemo, useState } from 'react';
import { useLocale } from 'next-intl';
import { AlertTriangle, CheckCircle2, Download, RefreshCw, Search } from 'lucide-react';
import { useArAging } from '@/hooks/useArAging';
import { Card } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { formatDate, formatCurrency } from '@/lib/utils';
import { useReportOutput } from '@/hooks/useReportOutput';

export function ArAgingTab({ onOutputReady }: { onOutputReady?: ReportReadyChange } = {}) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const today = todayIsoDate();
  const [selectedDate, setSelectedDate] = useState(() => readReportAsOf('ar', today));
  const [asOf, setAsOf] = useState(() => readReportAsOf('ar', today));

  const [search, setSearch] = useState('');
  const { rows, summary, reconciliation, deposits, detailSnapshotDate, historicalDetailAvailable, loading, error, reload } = useArAging(asOf);

  const ready = !loading && !error && !!reconciliation && asOf === selectedDate;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput('standard', isAr, JSON.stringify([asOf, search]), ready);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((row) =>
      row.customerNameAr.toLowerCase().includes(query)
      || (row.customerNameEn ?? '').toLowerCase().includes(query),
    );
  }, [rows, search]);

  const currentTotal = summary.current + summary.days1to30;
  const cards = [
    { key: 'current', labelAr: 'حالي وحتى 30 يوماً', labelEn: 'Current to 30 days', amount: currentTotal, tone: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
    { key: '31-60', labelAr: '31–60 يوماً', labelEn: '31–60 days', amount: summary.days31to60, tone: 'text-amber-700 bg-amber-50 border-amber-200' },
    { key: '61-90', labelAr: '61–90 يوماً', labelEn: '61–90 days', amount: summary.days61to90, tone: 'text-orange-700 bg-orange-50 border-orange-200' },
    { key: '91+', labelAr: 'أكثر من 90 يوماً', labelEn: 'Over 90 days', amount: summary.days91plus, tone: 'text-red-700 bg-red-50 border-red-200' },
  ];

  function exportCsv() {
    downloadCSV([
      [reportTitle('ar', isAr)],
      [isAr ? 'كما في تاريخ' : 'As of date', asOf],
      [isAr ? 'نطاق تفاصيل العملاء' : 'Customer detail scope', search.trim() ? (isAr ? 'نتائج البحث' : 'Search results') : (isAr ? 'كل العملاء' : 'All customers')],
      [isAr ? 'عدد العملاء في الملف' : 'Customers in this file', filtered.length],
      [isAr ? 'رصيد الفواتير المفتوحة للوكالة (ر.س)' : 'Agency open invoice balance (SAR)', summary.totalOutstanding / 100],
      [isAr ? 'العميل' : 'Customer', isAr ? 'عدد الفواتير' : 'Invoices', isAr ? 'حالي وحتى 30' : 'Current to 30', '31-60', '61-90', '91+', isAr ? 'الإجمالي' : 'Total'],
      ...filtered.map((row) => [
        isAr ? row.customerNameAr : (row.customerNameEn || row.customerNameAr),
        row.invoiceCount,
        (row.current + row.days1to30) / 100,
        row.days31to60 / 100,
        row.days61to90 / 100,
        row.days91plus / 100,
        row.totalOutstanding / 100,
      ]),
      [],
      [isAr ? 'مطابقة دفتر الأستاذ لكامل الوكالة' : 'Agency-wide ledger reconciliation'],
      [isAr ? 'رصيد دفتر الحسابات 1120' : 'GL account 1120', (reconciliation?.glReceivableBalance ?? 0) / 100],
      ...(reconciliation && reconciliation.difference !== null ? [
        [isAr ? 'الافتتاحي دون تاريخ استحقاق' : 'Unaged opening', reconciliation.openingBalanceHalalas / 100],
        [isAr ? 'إجمالي ذمم الوكالة' : 'Agency receivables', reconciliation.subledgerTotal / 100],
        [isAr ? 'فرق المطابقة' : 'Reconciliation difference', reconciliation.difference / 100],
      ] : [[isAr ? 'تفاصيل تقريبية، المطابقة التاريخية غير متاحة' : 'Approximate detail, historical reconciliation unavailable']]),
      ...(deposits ? [
        [isAr ? 'سندات غير مخصصة' : 'Unapplied receipts', deposits.unappliedHalalas / 100],
        [isAr ? 'فائض الإشعارات الدائنة' : 'Credit surplus', deposits.surplusHalalas / 100],
        ['GL 2300', deposits.glBalance / 100],
        [isAr ? 'فرق الودائع' : 'Deposit difference', deposits.difference / 100],
      ] : []),
    ], reportFileName('ar', isAr, asOf));
  }

  return (
    <div className="space-y-5">
      {ready && <FinancialReportHeader id="ar" isAr={isAr} period={{kind:"asOf",asOf}} />}
      <Card padding="sm">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">{isAr ? 'كما في تاريخ' : 'As of date'}</label>
            <input type="date" lang={locale} dir="ltr" value={selectedDate} max={today} onChange={(event) => setSelectedDate(event.target.value)}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
          </div>
          <button type="button" onClick={() => { writeReportQuery({ arAsOf: selectedDate }); selectedDate === asOf ? reload() : setAsOf(selectedDate); }} disabled={loading || !selectedDate}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium hover:bg-brand-700 disabled:opacity-50">
            <RefreshCw size={14} />{isAr ? 'تحديث' : 'Refresh'}
          </button>
          <button type="button" onClick={exportCsv} disabled={!ready}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 text-slate-600 text-sm font-medium hover:bg-slate-50 disabled:opacity-50">
            <Download size={14} />{isAr ? 'تصدير CSV' : 'Export CSV'}
          </button>
        </div>
      </Card>

      {error ? <Card><p className="text-red-600 text-sm py-4 text-center">{error}</p></Card> : null}
      {loading ? <div className="flex justify-center py-20"><Spinner size="lg" /></div> : null}

      {!loading && reconciliation && reconciliation.difference !== null ? (
        <ReconciliationDetails isAr={isAr} warning={!reconciliation.reconciled} summary={<>{isAr ? 'فرق مطابقة الذمم: ' : 'Receivables reconciliation difference: '}<bdi>{formatCurrency(reconciliation.difference, fmtLocale)}</bdi>{reconciliation.reconciled ? (isAr ? ' — مطابقة' : ' — reconciled') : (isAr ? ' — يحتاج مراجعة' : ' — review required')}</>}>
        <div className={`flex items-start gap-3 px-4 py-3 rounded-xl border text-sm ${reconciliation.reconciled ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-amber-50 border-amber-300 text-amber-800'}`}>
          {reconciliation.reconciled ? <CheckCircle2 size={18} className="mt-0.5 flex-shrink-0" /> : <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />}
          <div>
            <p className="font-bold">
              {reconciliation.reconciled
                ? (isAr ? 'أعمار الذمم مطابقة لدفتر الحسابات' : 'Aging reconciles to the general ledger')
                : (isAr ? 'يوجد فرق بين تفاصيل العملاء ودفتر الحسابات' : 'Customer detail differs from the general ledger')}
            </p>
            <p className="text-xs mt-0.5">
              {isAr ? 'الرصيد الافتتاحي دون تاريخ استحقاق: ' : 'Unaged opening: '}{formatCurrency(reconciliation.openingBalanceHalalas, fmtLocale)}
              {' · '}{isAr ? 'إجمالي ذمم الوكالة: ' : 'Agency receivables: '}{formatCurrency(reconciliation.subledgerTotal, fmtLocale)}
              {' · '}{isAr ? 'رصيد الحساب 1120: ' : 'GL 1120 balance: '}{formatCurrency(reconciliation.glReceivableBalance, fmtLocale)}
              {' · '}{isAr ? 'الفرق: ' : 'Difference: '}{formatCurrency(reconciliation.difference, fmtLocale)}
            </p>
          </div>
        </div>
        </ReconciliationDetails>
      ) : null}

      {!loading && deposits && (
        <ReconciliationDetails isAr={isAr} warning={!deposits.reconciled} summary={<>{isAr ? 'ودائع العملاء: ' : 'Customer deposits: '}<bdi>{formatCurrency(deposits.glBalance, fmtLocale)}</bdi>{deposits.reconciled ? (isAr ? ' — مطابقة' : ' — reconciled') : <>{isAr ? ' — فرق يحتاج مراجعة: ' : ' — difference requires review: '}<bdi>{formatCurrency(deposits.difference, fmtLocale)}</bdi></>}</>}>
        <div className={`rounded-xl border px-4 py-3 text-sm ${deposits.reconciled ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-amber-50 border-amber-300 text-amber-800'}`}>
          <p className="font-bold">{deposits.reconciled
            ? (isAr ? 'ودائع العملاء مطابقة لدفتر الحسابات' : 'Customer deposits reconcile to the ledger')
            : (isAr ? 'يوجد فرق في ودائع العملاء' : 'Customer deposit discrepancy')}</p>
          <p className="mt-1 text-xs">
            {isAr ? 'سندات غير مخصصة: ' : 'Unapplied receipts: '}{formatCurrency(deposits.unappliedHalalas, fmtLocale)}
            {' · '}{isAr ? 'فائض الإشعارات الدائنة: ' : 'Credit surplus: '}{formatCurrency(deposits.surplusHalalas, fmtLocale)}
            {' · GL 2300: '}{formatCurrency(deposits.glBalance, fmtLocale)}
            {' · '}{isAr ? 'الفرق: ' : 'Difference: '}{formatCurrency(deposits.difference, fmtLocale)}
          </p>
        </div>
        </ReconciliationDetails>
      )}

      {!loading && !historicalDetailAvailable ? (
        <div className="flex items-start gap-3 px-4 py-3 rounded-xl border bg-amber-50 border-amber-300 text-amber-800 text-sm">
          <AlertTriangle size={18} className="mt-0.5 flex-shrink-0" />
          <p>
            {isAr
              ? `تفاصيل العملاء تعتمد حالة السداد المحفوظة بتاريخ ${formatDate(detailSnapshotDate, fmtLocale)}. التوزيع تقريبي والمطابقة التاريخية غير متاحة.`
              : `Customer detail uses payment state saved at ${formatDate(detailSnapshotDate, fmtLocale)}. Allocation is approximate and historical reconciliation is unavailable.`}
            {reconciliation && <span className="block">GL 1120 · {formatCurrency(reconciliation.glReceivableBalance, fmtLocale)}</span>}
          </p>
        </div>
      ) : null}

      {!loading && !error ? (
        <>
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
            {cards.map((card) => (
              <div key={card.key} className={`rounded-2xl border p-4 ${card.tone}`}>
                <p className="text-xs font-bold mb-2">{isAr ? card.labelAr : card.labelEn}</p>
                <p className="text-xl font-extrabold tabular-nums">{formatCurrency(card.amount, fmtLocale)}</p>
              </div>
            ))}
          </div>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1">{isAr ? 'المستحق على الفواتير المفتوحة' : 'Open invoice balance'}</p>
                <p className="text-2xl font-extrabold text-slate-900 tabular-nums">{formatCurrency(summary.totalOutstanding, fmtLocale)}</p>
                <p className="text-xs text-slate-400 mt-0.5">{rows.reduce((sum, row) => sum + row.invoiceCount, 0)} {isAr ? 'فاتورة مفتوحة' : 'open invoice(s)'}</p>
              </div>
              <div className="relative w-full sm:w-72">
                <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input value={search} onChange={(event) => setSearch(event.target.value)}
                  placeholder={isAr ? 'بحث باسم العميل...' : 'Search customer...'}
                  className="w-full ps-9 pe-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-brand-400" />
              </div>
            </div>
          </Card>

          {filtered.length === 0 ? (
            <Card><p className="text-sm text-slate-400 text-center py-10">{isAr ? 'لا توجد فواتير مفتوحة' : 'No open invoices'}</p></Card>
          ) : (
            <Card padding="none">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="bg-slate-50 border-b border-slate-200 text-xs text-slate-500">
                    <th className="text-start px-5 py-3">{isAr ? 'العميل' : 'Customer'}</th>
                    <th className="text-center px-3 py-3">{isAr ? 'الفواتير' : 'Invoices'}</th>
                    <th className="text-end px-3 py-3">{isAr ? 'حالي–30' : 'Current–30'}</th>
                    <th className="text-end px-3 py-3">31–60</th>
                    <th className="text-end px-3 py-3">61–90</th>
                    <th className="text-end px-3 py-3">91+</th>
                    <th className="text-end px-5 py-3">{isAr ? 'الإجمالي' : 'Total'}</th>
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {filtered.map((row) => (
                      <tr key={row.customerId ?? `walkin-${row.customerNameAr}`} className="hover:bg-slate-50/60">
                        <td className="px-5 py-3 font-semibold text-slate-800">{isAr ? row.customerNameAr : (row.customerNameEn || row.customerNameAr)}</td>
                        <td className="px-3 py-3 text-center text-slate-500">{row.invoiceCount}</td>
                        <td className="px-3 py-3 text-end tabular-nums">{formatCurrency(row.current + row.days1to30, fmtLocale)}</td>
                        <td className="px-3 py-3 text-end tabular-nums text-amber-700">{formatCurrency(row.days31to60, fmtLocale)}</td>
                        <td className="px-3 py-3 text-end tabular-nums text-orange-700">{formatCurrency(row.days61to90, fmtLocale)}</td>
                        <td className="px-3 py-3 text-end tabular-nums text-red-700">{formatCurrency(row.days91plus, fmtLocale)}</td>
                        <td className="px-5 py-3 text-end font-bold tabular-nums">{formatCurrency(row.totalOutstanding, fmtLocale)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      ) : null}
    </div>
  );
}
