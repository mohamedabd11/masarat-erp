'use client';
import Link from 'next/link';
import { FinancialReportHeader } from '@/components/reports/FinancialReportHeader';
import { reportReadMessage } from '@/lib/report-read-message';
import { reportCount } from '@/lib/report-count';
import { supplierDifferencePercent } from '@/lib/supplier-cash-report';
import { MobileList, MobileListItem } from '@/components/ui/MobileList';
import { ReportTableRegion } from '@/components/ui/ReportTableRegion';
import { MetricInfo, ReconciliationDetails } from '@/components/ui/ReportDisclosure';
import { bookingServiceName } from '@/lib/booking-voucher';

import { Fragment, useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { Card } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { formatCurrency, formatCount, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { apiFetch } from '@/lib/api-client';
import { useReportOutput } from '@/hooks/useReportOutput';
import { downloadCSV as saveCSV } from '@/lib/csv-download';
import { useReportsData, type MonthlyRow, type TypeMixRow } from '@/hooks/useReportsData';
import { dashboardCsvRows, type ReportPeriod } from '@/lib/reports-dashboard-model';
import { todayIsoDate, reportRangeIssue } from '@/lib/report-dates';
import { useChartOfAccounts, type ChartAccountWithBalance as ChartAccount } from '@/hooks/useChartOfAccounts';
import { readReportTab, readReportRange, writeReportRange, writeReportQuery, readReportAsOf, readReportDepth } from '@/lib/report-location';
import { ReportTabs } from '@/components/reports/ReportTabs';
import { ReportRangeFeedback } from '@/components/reports/ReportRangeFeedback';
import { useReportReadiness, type ReportReadyChange } from '@/hooks/useReportReadiness';
import { reportTitle, reportFileName, type ReportId } from '@/lib/report-catalog';
import { EquityMovementTab } from '@/components/reports/EquityMovementTab';
import { useIncomeStatement } from '@/hooks/useIncomeStatement';
import { ArAgingTab } from '@/components/reports/ArAgingTab';
import { supplierAgingCsvRows, supplierAgingReconciliationRows, type SupplierAgingRow, type AgingTotals, type SupplierAgingReconciliation } from '@/lib/supplier-aging-report';
import { TrialBalanceTab } from '@/components/accounting/TrialBalanceTab';
import { useSubscription } from '@/providers/SubscriptionProvider';
import {
  rollupAccountAmounts,
  type CoaAmountRow,
  type CoaHierarchyAccount,
  type CoaReportDepth,
} from '@/lib/coa-hierarchy';
import {
  TrendingUp, TrendingDown, BarChart3, Download,
  FileText, CheckCircle2, AlertCircle, Printer,
  ChevronDown, ChevronRight, Receipt, Wallet,
  Building2, Scale, ListTree, Stamp, Calendar,
  PieChart, ChevronLeft,
} from 'lucide-react';

// ─── Types ────────────────────────────────────────────────────────────────────

interface VatDateRange {
  from: string;
  to: string;
}
interface VatReturnData {
  period: { from: string; to: string };
  sales: { count: number; netAmount: number; vatAmount: number; grossAmount: number };
  creditNotes: { count: number; netAmount: number; vatAmount: number };
  purchases: { count: number; netAmount: number; vatAmount: number; linkedInputVat: number; inputVatDifference: number; unmatchedCount: number };
  summary: {
    standardRatedSales: number;
    zeroRatedSales: number;
    exemptSales: number;
    outOfScopeSales: number;
    unclassifiedSales: number;
    unclassifiedCount: number;
    outputVat: number;
    inputVat: number;
    netVatPayable: number;
  };
  reconciliation: {
    outputVatFromInvoices: number;
    outputVatFromGl: number;
    difference: number;
    reconciled: boolean;
  };
}

interface TrialAccount {
  code: string;
  nameAr: string;
  nameEn: string;
  category: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  openDebit: number;
  openCredit: number;
  mvtDebit: number;
  mvtCredit: number;
}




const VAT_REPORT_YEAR = Number(todayIsoDate().slice(0, 4));
const VAT_QUICK_PERIODS: { id: string; labelAr: string; labelEn: string; from: string; to: string }[] = [
  { id: 'q1', labelAr: `ر١ ${VAT_REPORT_YEAR}`, labelEn: `Q1 ${VAT_REPORT_YEAR}`, from: `${VAT_REPORT_YEAR}-01-01`, to: `${VAT_REPORT_YEAR}-03-31` },
  { id: 'q2', labelAr: `ر٢ ${VAT_REPORT_YEAR}`, labelEn: `Q2 ${VAT_REPORT_YEAR}`, from: `${VAT_REPORT_YEAR}-04-01`, to: `${VAT_REPORT_YEAR}-06-30` },
  { id: 'q3', labelAr: `ر٣ ${VAT_REPORT_YEAR}`, labelEn: `Q3 ${VAT_REPORT_YEAR}`, from: `${VAT_REPORT_YEAR}-07-01`, to: `${VAT_REPORT_YEAR}-09-30` },
  { id: 'q4', labelAr: `ر٤ ${VAT_REPORT_YEAR}`, labelEn: `Q4 ${VAT_REPORT_YEAR}`, from: `${VAT_REPORT_YEAR}-10-01`, to: `${VAT_REPORT_YEAR}-12-31` },
  { id: 'fy', labelAr: `سنوي ${VAT_REPORT_YEAR}`, labelEn: `FY ${VAT_REPORT_YEAR}`, from: `${VAT_REPORT_YEAR}-01-01`, to: `${VAT_REPORT_YEAR}-12-31` },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function closingDebit(a: TrialAccount)  { return Math.max(0, a.openDebit  + a.mvtDebit  - a.openCredit - a.mvtCredit); }
function closingCredit(a: TrialAccount) { return Math.max(0, a.openCredit + a.mvtCredit - a.openDebit  - a.mvtDebit); }

function accountToTrial(a: ChartAccount): TrialAccount {
  // Distribute opening balance to the correct side based on account type
  const debitNormal = a.type === 'asset' || a.type === 'expense';
  const opening = a.openingBalanceHalalas ?? 0;
  return {
    code: a.code,
    nameAr: a.nameAr,
    nameEn: (a.nameEn ?? '') || a.nameAr,
    category: a.type as TrialAccount['category'],
    openDebit:  debitNormal ? opening : 0,
    openCredit: debitNormal ? 0 : opening,
    mvtDebit:  a.debitTotal  ?? 0,
    mvtCredit: a.creditTotal ?? 0,
  };
}

const CATEGORY_META: Record<TrialAccount['category'], { labelAr: string; labelEn: string; borderColor: string; textColor: string; bgColor: string }> = {
  asset:     { labelAr: 'الأصول',           labelEn: 'Assets',          borderColor: 'border-brand-300',   textColor: 'text-brand-700',   bgColor: 'bg-brand-50' },
  liability: { labelAr: 'الالتزامات',           labelEn: 'Liabilities',     borderColor: 'border-red-300',     textColor: 'text-red-700',     bgColor: 'bg-red-50' },
  equity:    { labelAr: 'حقوق الملكية',     labelEn: 'Equity',          borderColor: 'border-purple-300',  textColor: 'text-purple-700',  bgColor: 'bg-purple-50' },
  revenue:   { labelAr: 'الإيرادات',        labelEn: 'Revenue',         borderColor: 'border-emerald-300', textColor: 'text-emerald-700', bgColor: 'bg-emerald-50' },
  expense:   { labelAr: 'المصروفات',        labelEn: 'Expenses',        borderColor: 'border-amber-300',   textColor: 'text-amber-700',   bgColor: 'bg-amber-50' },
};

// ─── Sub-components ───────────────────────────────────────────────────────────

function KpiCard({ icon, iconBg, iconColor, label, value, sub, trend }: {
  icon: ReactNode; iconBg: string; iconColor: string; label: string;
  value: string | number; sub?: string; trend?: { pct: number; up: boolean };
}) {
  return (
    <Card className="flex flex-col sm:flex-row items-start gap-3">
      <div className={cn('p-3 rounded-xl flex-shrink-0', iconBg)}>
        <span className={iconColor}>{icon}</span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-bold uppercase tracking-widest text-content-secondary mb-1">{label}</p>
        <p className="text-xl sm:text-2xl font-extrabold text-content-primary tabular-nums [overflow-wrap:anywhere]">{value}</p>
        {sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
        {trend && (
          <span className={cn('inline-flex items-center gap-0.5 mt-1.5 text-xs font-semibold px-2 py-0.5 rounded-full',
            trend.up ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-600')}>
            {trend.up ? '↑' : '↓'} {trend.pct}%
          </span>
        )}
      </div>
    </Card>
  );
}

function LoadingPane() {
  return (
    <div className="flex justify-center items-center py-24">
      <Spinner size="lg" />
    </div>
  );
}

function YearNav({ year, setYear, isAr }: { year: number; setYear: (y: number) => void; isAr: boolean }) {
  const currentYear = Number(todayIsoDate().slice(0, 4));
  return (
    <div className="flex items-center gap-1">
      <button onClick={() => setYear(year - 1)} aria-label={isAr ? 'السنة السابقة' : 'Previous year'}
        className="p-1 rounded hover:bg-slate-100 text-slate-500 transition-colors">
        <ChevronLeft size={16} />
      </button>
      <span className="text-sm font-semibold text-slate-700 w-14 text-center tabular-nums">{year}</span>
      <button onClick={() => setYear(year + 1)} disabled={year >= currentYear} aria-label={isAr ? 'السنة التالية' : 'Next year'}
        className="p-1 rounded hover:bg-slate-100 text-slate-500 transition-colors disabled:opacity-30">
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

// ─── Overview Tab ─────────────────────────────────────────────────────────────

function ReportLoadError({ isAr }: { isAr: boolean }) {
  return <Card><p role="alert" className="text-sm text-red-700 text-center py-8">
    {isAr ? 'تعذّر تحميل التقرير. أعد المحاولة.' : 'Unable to load the report. Please retry.'}
  </p></Card>;
}

function OverviewTab({ monthly, typeMix, loading, error, period, year, setYear, isAr, fmtLocale }: {
  monthly: MonthlyRow[]; typeMix: TypeMixRow[]; loading: boolean; error: boolean;
  period: { from: string; to: string } | null;
  year: number; setYear: (y: number) => void; isAr: boolean; fmtLocale: string;
}) {
  const totalRev = monthly.reduce((s, m) => s + m.rev, 0);
  const totalVat = monthly.reduce((s, m) => s + m.vat, 0);
  const totalBook = monthly.reduce((s, m) => s + m.bookings, 0);
  const totalDocs = monthly.reduce((s, m) => s + m.documents, 0);
  const totalRevenue = monthly.reduce((s, m) => s + m.revenue, 0);
  const totalExpenses = monthly.reduce((s, m) => s + m.expenses, 0);
  const totalNet = monthly.reduce((s, m) => s + m.netIncome, 0);
  const maxRev = Math.max(...monthly.map(m => Math.abs(m.rev)), 1);
  if (loading) return <LoadingPane />;
  if (error) return <ReportLoadError isAr={isAr} />;
  return (
    <div className="space-y-6">
      {period && <FinancialReportHeader id="overview" isAr={isAr} period={{kind:"range",...period}} />}

      {period && <MetricInfo isAr={isAr}><p className="text-xs text-slate-500">
        {isAr ? `الفترة حتى ${formatDate(period.to, fmtLocale)} · عدد الحجوزات يشمل الملغى وبتوقيت الرياض، والفواتير بتاريخ إصدارها، والربح بتاريخ القيد`
          : `Through ${formatDate(period.to, fmtLocale)} · booking creation, invoice issue, and journal dates`}
      </p></MetricInfo>}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard icon={<TrendingUp size={20} />} iconBg="bg-brand-50" iconColor="text-brand-600"
          label={isAr ? 'صافي الفواتير قبل الضريبة' : 'Net Invoices excl. VAT'} value={formatCurrency(totalRev, fmtLocale)}
          sub={`${reportCount(totalDocs, 'document', isAr)} ${isAr ? 'بعد الإشعارات' : 'after notes'}`} />
        <KpiCard icon={<BarChart3 size={20} />} iconBg="bg-sky-50" iconColor="text-sky-600"
          label={isAr ? 'الحجوزات (تشمل الملغاة)' : 'Bookings (including cancelled)'} value={formatCount(totalBook, fmtLocale)}
          sub={isAr ? 'عمليات الحجز وليست مستندات الفوترة' : 'Booking records, not invoice documents'} />
        <KpiCard icon={<Wallet size={20} />} iconBg={totalNet >= 0 ? 'bg-emerald-50' : 'bg-red-50'}
          iconColor={totalNet >= 0 ? 'text-emerald-600' : 'text-red-600'}
          label={isAr ? 'صافي الربح / الخسارة' : 'Net Profit / Loss'} value={formatCurrency(totalNet, fmtLocale)}
          sub={isAr ? 'من القيود المحاسبية المرحلة' : 'From posted accounting journals'} />
        <KpiCard icon={<Receipt size={20} />} iconBg="bg-amber-50" iconColor="text-amber-600"
          label={isAr ? 'صافي ضريبة المخرجات' : 'Net Output VAT'} value={formatCurrency(totalVat, fmtLocale)}
          sub={isAr ? 'بعد الإشعارات وقبل خصم ضريبة المدخلات' : 'After notes, before input VAT'} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Card>
          <div className="flex items-center justify-between mb-5">
            <h2 className="text-base font-semibold text-slate-900">{isAr ? 'صافي الفواتير الشهري' : 'Monthly Net Invoices'}</h2>
            <YearNav year={year} setYear={setYear} isAr={isAr} />
          </div>
          {monthly.length === 0 ? <p className="text-sm text-slate-400 text-center py-8">{isAr ? 'لا توجد حركة لهذه السنة' : 'No activity for this year'}</p> :
            <div className="space-y-3.5">{monthly.map(m => {
              const widthPct = Math.round(Math.abs(m.rev) / maxRev * 100);
              return <div key={m.month} className="flex items-center gap-3">
                <span className="w-12 text-xs text-slate-500 flex-shrink-0 text-end font-medium">{isAr ? m.nameAr : m.nameEn}</span>
                <div className="flex-1 bg-slate-100 rounded-full h-7 overflow-hidden relative">
                  <div className={cn('h-full rounded-full flex items-center justify-end pe-3 transition-all duration-700',
                    m.rev < 0 ? 'bg-red-500' : 'bg-brand-500')} style={{ width: `${widthPct}%` }}>
                    {widthPct > 18 && <span className="text-xs font-semibold text-white whitespace-nowrap">{reportCount(m.documents, 'document', isAr)}</span>}
                  </div>
                </div>
                <div className="w-32 flex-shrink-0 text-end">
                  <p className="text-xs font-bold text-slate-900 tabular-nums">{formatCurrency(m.rev, fmtLocale)}</p>
                  <p className={cn('text-[10px] font-medium', m.netIncome < 0 ? 'text-red-600' : 'text-emerald-600')}>
                    {isAr ? 'صافي الربح: ' : 'Net: '}{formatCurrency(m.netIncome, fmtLocale)}
                  </p>
                </div>
              </div>;
            })}</div>}
        </Card>
        <Card>
          <h2 className="text-base font-semibold text-slate-900 mb-5">{isAr ? 'توزيع الحجوزات حسب الخدمة' : 'Bookings by Service Type'}</h2>
          {typeMix.length === 0 ? <p className="text-sm text-slate-400 text-center py-8">{isAr ? 'لا توجد حجوزات بعد' : 'No bookings yet'}</p> :
            <div className="space-y-3">{typeMix.map(t => <div key={t.type}>
              <div className="flex items-center justify-between text-sm mb-1.5">
                <span className="flex items-center gap-2 font-medium text-slate-700"><span className={cn('w-2 h-2 rounded-full', t.dot)} />{isAr ? t.nameAr : t.nameEn}</span>
                <span className="text-xs font-bold tabular-nums text-slate-900">{formatCount(t.count, fmtLocale)} · {t.pct}%</span>
              </div>
              <div className="w-full bg-slate-100 rounded-full h-2"><div className={cn('h-2 rounded-full', t.color)} style={{ width: `${t.pct}%` }} /></div>
            </div>)}</div>}
          <div className="mt-5 pt-4 border-t border-surface-border flex justify-between text-sm font-bold">
            <span>{isAr ? 'الإجمالي' : 'Total'}</span><span className="text-brand-700">{reportCount(totalBook, 'booking', isAr)}</span>
          </div>
        </Card>
      </div>
      <Card padding="none">
        <div className="px-6 py-4 border-b border-surface-border flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">{isAr ? 'التقرير الشهري التفصيلي' : 'Detailed Monthly Report'}</h2>
          <YearNav year={year} setYear={setYear} isAr={isAr} />
        </div>
        {monthly.length === 0 ? <p className="text-sm text-slate-400 text-center py-12">{isAr ? 'لا توجد حركة لهذه السنة' : 'No activity for this year'}</p> :
          <div className="overflow-x-auto"><table className="w-full text-sm whitespace-nowrap">
            <thead><tr className="bg-slate-50 border-b border-surface-border">
              {(isAr ? ['الشهر','الحجوزات','مستندات الفوترة','صافي الفواتير','صافي ضريبة المخرجات','إيرادات الشهر','المصروفات','صافي الربح / الخسارة']
                : ['Month','Bookings','Invoice docs','Net invoices','Net Output VAT','Monthly recognized revenue','Expenses','Net profit / loss'])
                .map((label, i) => <th key={label} className={cn('py-3 px-3 text-xs font-semibold text-slate-500', i ? 'text-end' : 'text-start ps-6')}>{label}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-surface-border">{monthly.map(m => <tr key={m.month}>
              <td className="ps-6 py-3 font-semibold">{isAr ? m.nameAr : m.nameEn}</td>
              <td className="px-3 py-3 text-end">{formatCount(m.bookings, fmtLocale)}</td><td className="px-3 py-3 text-end">{formatCount(m.documents, fmtLocale)}</td>
              {[m.rev,m.vat,m.revenue,m.expenses,m.netIncome].map((value, i) => <td key={i} className={cn('px-3 py-3 text-end font-mono', i === 4 && (value < 0 ? 'text-red-700' : 'text-emerald-700'))}>{formatCurrency(value, fmtLocale)}</td>)}
            </tr>)}</tbody>
            <tfoot><tr className="border-t-2 border-slate-300 bg-slate-50 font-bold">
              <td className="ps-6 py-3">{isAr ? 'الإجمالي' : 'Total'}</td>
              <td className="px-3 py-3 text-end">{formatCount(totalBook, fmtLocale)}</td><td className="px-3 py-3 text-end">{formatCount(totalDocs, fmtLocale)}</td>
              {[totalRev,totalVat,totalRevenue,totalExpenses,totalNet].map((value, i) => <td key={i} className="px-3 py-3 text-end font-mono">{formatCurrency(value, fmtLocale)}</td>)}
            </tr></tfoot>
          </table></div>}
      </Card>
    </div>
  );
}

// ─── Trial Balance Tab ─────────────────────────────────────────────────────────

// ─── Income Statement Tab ─────────────────────────────────────────────────────

const QUARTER_OPTS: { value: 0 | 1 | 2 | 3 | 4; ar: string; en: string }[] = [
  { value: 0, ar: 'السنة كاملة', en: 'Full Year' },
  { value: 1, ar: 'ر١ (يناير–مارس)',   en: 'Q1 Jan–Mar' },
  { value: 2, ar: 'ر٢ (أبريل–يونيو)', en: 'Q2 Apr–Jun' },
  { value: 3, ar: 'ر٣ (يوليو–سبتمبر)',en: 'Q3 Jul–Sep' },
  { value: 4, ar: 'ر٤ (أكتوبر–ديسمبر)',en: 'Q4 Oct–Dec' },
];

function IncomeStatementTab({ accounts, isAr, fmtLocale, onOutputReady }: { accounts: ChartAccount[]; isAr: boolean; fmtLocale: string; onOutputReady?: ReportReadyChange }) {
  const [customPeriod, setCustomPeriod] = useState<ReportPeriod | null>(() => readReportRange('pl', null));
  const [dateDraft, setDateDraft] = useState<ReportPeriod | null>(null);
  const {
    revenueLines: directRevenueLines, expenseLines: directExpenseLines,
    totalRevenue, totalExpense,
    grossProfit, grossProfitBasis, netProfit,
    grossMargin, netMargin,
    loading, error, year, quarter, setYear, setQuarter,
    fromDate, toDate, period,
  } = useIncomeStatement(customPeriod);
  const dates = dateDraft ?? period;
  const validDates = !reportRangeIssue(dates.from, dates.to);
  const unapplied = dates.from !== period.from || dates.to !== period.to;
  const ready = validDates && !unapplied && !loading && !error;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV, printReport } = useReportOutput('standard', isAr, JSON.stringify(dates), ready);
  function editDates(next: ReportPeriod) { writeReportRange('pl', next); if (next.from === dates.from && next.to === dates.to) return; onOutputReady?.(false); setDateDraft(next); }
  const [reportDepth, setDepth] = useState<CoaReportDepth>(() => readReportDepth('pl'));
  function setReportDepth(value: CoaReportDepth) { setDepth(value); writeReportQuery({ plDepth: String(value) }); }
  const { revenueLines, expenseLines } = useMemo(() => {
    const knownCodes = new Set(accounts.map(account => account.code));
    const hierarchyAccounts: CoaHierarchyAccount[] = [
      ...accounts as CoaHierarchyAccount[],
      ...directRevenueLines.filter(line => !knownCodes.has(line.code)).map(line => ({
        id: `unmapped-revenue-${line.code}`, code: line.code, nameAr: line.nameAr, nameEn: line.nameEn,
        type: 'revenue' as const, parentId: null, level: 1, allowDirectEntry: true,
      })),
      ...directExpenseLines.filter(line => !knownCodes.has(line.code)).map(line => ({
        id: `unmapped-expense-${line.code}`, code: line.code, nameAr: line.nameAr, nameEn: line.nameEn,
        type: 'expense' as const, parentId: null, level: 1, allowDirectEntry: true,
      })),
    ];
    return {
      revenueLines: rollupAccountAmounts(
        hierarchyAccounts,
        new Map(directRevenueLines.map(line => [line.code, line.halalas])),
        reportDepth,
      ).filter(line => line.type === 'revenue').map(line => ({ ...line, halalas: line.amount })),
      expenseLines: rollupAccountAmounts(
        hierarchyAccounts,
        new Map(directExpenseLines.map(line => [line.code, line.halalas])),
        reportDepth,
      ).filter(line => line.type === 'expense').map(line => ({ ...line, halalas: line.amount })),
    };
  }, [accounts, directExpenseLines, directRevenueLines, reportDepth]);

  function handleExport() {
    if (!ready) return;
    downloadCSV([
      [reportTitle('pl', isAr)],
      [isAr ? 'من تاريخ' : 'Start date', period.from, isAr ? 'إلى تاريخ' : 'End date', period.to],
      isAr
        ? ['النوع', 'الكود', 'البند', 'المستوى', 'نوع السطر', 'المبلغ (ر.س)']
        : ['Type', 'Code', 'Account', 'Level', 'Row Type', 'Amount (SAR)'],
      ...revenueLines.map(line => [
        isAr ? 'إيرادات' : 'Revenue', line.code, isAr ? line.nameAr : (line.nameEn || line.nameAr), line.level,
        line.isSummary ? (isAr ? 'تجميعي' : 'Summary') : (isAr ? 'ترحيلي' : 'Posting'), line.halalas / 100,
      ]),
      ...expenseLines.map(line => [
        isAr ? 'مصروفات' : 'Expenses', line.code, isAr ? line.nameAr : (line.nameEn || line.nameAr), line.level,
        line.isSummary ? (isAr ? 'تجميعي' : 'Summary') : (isAr ? 'ترحيلي' : 'Posting'), line.halalas / 100,
      ]),
      ['', '', isAr ? 'إجمالي الإيرادات' : 'Total revenue', '', '', totalRevenue / 100],
      ['', '', isAr ? 'إجمالي المصروفات' : 'Total expenses', '', '', totalExpense / 100],
      ['', '', isAr ? 'صافي الربح أو الخسارة' : 'Net profit or loss', '', '', netProfit / 100],
    ], reportFileName('pl', isAr, `${period.from}-${period.to}`));
  }

  const periodLabel = (() => {
    const fmt = (d: Date) => d.toLocaleDateString(isAr ? 'ar-SA' : 'en-SA', { calendar: 'gregory', timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
    const endDisplay = new Date(toDate.getTime() - 1);
    return `${fmt(fromDate)} — ${fmt(endDisplay)}`;
  })();

  return (
    <div className="space-y-5">
      {ready && <><FinancialReportHeader id="pl" isAr={isAr} period={{kind:"range",...period}} details={[`${isAr?'مستوى عرض الحسابات':'Account display depth'}: ${reportDepth==='all'?(isAr?'الكل':'All'):reportDepth}`]} />
      <p className="text-xs text-content-secondary">{isAr?(grossProfitBasis==='reviewed_classification'?'مجمل الربح وفق تصنيفات عرض الفترة المحفوظة، بنفس أساس حزمة القوائم.':'مجمل الربح التشغيلي = إجمالي الإيراد ناقص حساب 5000؛ يظل مرجعًا حتى اكتمال مراجعة تصنيفات الفترة في حزمة القوائم.'):(grossProfitBasis==='reviewed_classification'?'Gross profit uses the saved period classifications, on the same basis as the financial package.':'Operating gross profit = total revenue less account 5000; it remains a reference until the period classifications are reviewed in the financial package.')}</p></>}

      {/* Period selector */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 print:hidden">
        <div className="flex items-center gap-1 flex-shrink-0">
          <YearNav year={year} setYear={value => { writeReportQuery({ plFrom: null, plTo: null }); setCustomPeriod(null); setDateDraft(null); setYear(value); }} isAr={isAr} />
        </div>
        <div className="flex gap-1 flex-wrap">
          {QUARTER_OPTS.map(q => (
            <button key={q.value}
              onClick={() => { writeReportQuery({ plFrom: null, plTo: null, plQuarter: String(q.value) }); setCustomPeriod(null); setDateDraft(null); setQuarter(q.value); }}
              disabled={q.value > 0 && new Date(Date.UTC(year, (q.value - 1) * 3, 1)) > new Date()}
              className={cn('px-3 py-1.5 rounded-lg text-xs font-bold transition-colors',
                !customPeriod && quarter === q.value
                  ? 'bg-brand-600 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50',
                'disabled:opacity-30 disabled:cursor-not-allowed')}>
              {isAr ? q.ar : q.en}
            </button>
          ))}
        </div>
        <ReportDepthSelect value={reportDepth} onChange={setReportDepth} isAr={isAr} />
        <span className="text-xs text-slate-400 font-mono ms-auto hidden sm:block">{periodLabel}</span>
      </div>
      <form className="flex flex-wrap items-end gap-3 print:hidden" onSubmit={event => {
        event.preventDefault();
        if (validDates) setCustomPeriod(dates);
      }}>
        <label className="grid gap-1 text-sm">
          {isAr ? 'من تاريخ' : 'Start date'}
          <input type="date" lang={isAr ? 'ar' : 'en'} dir="ltr" aria-invalid={!validDates} required value={dates.from} onChange={event => editDates({ ...dates, from: event.target.value })} className="rounded-lg border px-2 py-1" />
        </label>
        <label className="grid gap-1 text-sm">
          {isAr ? 'إلى تاريخ' : 'End date'}
          <input type="date" lang={isAr ? 'ar' : 'en'} dir="ltr" aria-invalid={!validDates} required value={dates.to} onChange={event => editDates({ ...dates, to: event.target.value })} className="rounded-lg border px-2 py-1" />
        </label>
        <button type="submit" disabled={!validDates} className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {isAr ? 'تطبيق الفترة' : 'Apply dates'}
        </button>
        <ReportRangeFeedback from={dates.from} to={dates.to} isAr={isAr} unapplied={unapplied} />
      </form>
      {!validDates || unapplied ? null : loading ? <LoadingPane /> : error ? <ReportLoadError isAr={isAr} /> : <>

      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 print:hidden">
        <KpiCard icon={<TrendingUp size={18} />} iconBg="bg-brand-50" iconColor="text-brand-600"
          label={isAr ? 'إجمالي الإيرادات' : 'Total Revenue'}
          value={formatCurrency(totalRevenue, fmtLocale)} />
        <KpiCard icon={<TrendingDown size={18} />} iconBg="bg-amber-50" iconColor="text-amber-600"
          label={isAr ? 'إجمالي المصروفات' : 'Total Expenses'}
          value={formatCurrency(totalExpense, fmtLocale)} />
        <KpiCard
          icon={<Wallet size={18} />}
          iconBg={grossProfit >= 0 ? 'bg-sky-50' : 'bg-red-50'}
          iconColor={grossProfit >= 0 ? 'text-sky-600' : 'text-red-600'}
          label={isAr ? 'مجمل الربح' : 'Gross Profit'}
          value={formatCurrency(grossProfit, fmtLocale)}
          sub={`${grossMargin >= 0 ? '+' : '-'}${Math.abs(grossMargin)}% ${isAr ? 'هامش' : 'margin'}`} />
        <KpiCard
          icon={<Scale size={18} />}
          iconBg={netProfit >= 0 ? 'bg-emerald-50' : 'bg-red-50'}
          iconColor={netProfit >= 0 ? 'text-emerald-600' : 'text-red-600'}
          label={netProfit < 0 ? (isAr ? 'صافي الخسارة' : 'Net Loss') : (isAr ? 'صافي الربح' : 'Net Profit')}
          value={formatCurrency(netProfit, fmtLocale)}
          sub={`${netMargin >= 0 ? '+' : '-'}${Math.abs(netMargin)}% ${isAr ? 'هامش صافي' : 'net margin'}`} />
      </div>

      <Card padding="none">
        <div className="px-6 py-4 border-b border-surface-border flex items-center justify-between gap-3 flex-wrap">
          <div>

            <p className="text-xs text-slate-600 mt-0.5 print:hidden">{isAr ? 'من القيود المحاسبية المرحلة' : 'From posted accounting journals'}</p>

          </div>
          <div className="flex gap-2 print:hidden">
            <button onClick={handleExport}
              className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-700 border border-slate-200 rounded-lg px-3 py-1.5 hover:bg-slate-50 transition-colors">
              <Download size={13} />{isAr ? 'تصدير CSV' : 'Export CSV'}
            </button>
            <button onClick={() => printReport()}
              className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-700 border border-slate-200 rounded-lg px-3 py-1.5 hover:bg-slate-50 transition-colors">
              <Printer size={13} />{isAr ? 'طباعة' : 'Print'}
            </button>
          </div>
        </div>

        {revenueLines.length === 0 && expenseLines.length === 0 ? (
          <p className="text-sm text-slate-400 text-center py-16">
            {isAr ? 'لا توجد قيود إيرادات أو مصروفات في هذه الفترة' : 'No revenue or expense entries in this period'}
          </p>
        ) : (
          <div className="divide-y divide-surface-border">

            {/* Revenue */}
            <div>
              <div className="px-6 py-2 bg-emerald-50 border-b border-emerald-100">
                <span className="text-[11px] font-black uppercase tracking-widest text-emerald-700">
                  {isAr ? 'الإيرادات' : 'REVENUE'}
                </span>
              </div>
              {revenueLines.map(l => (
                <div key={l.code} className={cn('flex items-center justify-between px-6 py-3 hover:bg-surface-elevated transition-colors', l.isSummary && 'bg-surface-elevated font-semibold')}>
                  <span className="text-sm text-slate-600 flex items-center gap-2" style={{ paddingInlineStart: `${16 + Math.max(0, l.level - 1) * 16}px` }}>
                    <span className="font-mono text-[10px] text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">{l.code}</span>
                    {isAr ? l.nameAr : l.nameEn}
                  </span>
                  <span className="tabular-nums font-mono text-sm font-semibold text-slate-800">
                    {formatCurrency(l.halalas, fmtLocale)}
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between px-6 py-3 bg-emerald-50/40">
                <span className="text-sm font-bold text-slate-900 ps-4">{isAr ? 'إجمالي الإيرادات' : 'Total Revenue'}</span>
                <span className="tabular-nums font-mono text-sm font-black text-emerald-700">{formatCurrency(totalRevenue, fmtLocale)}</span>
              </div>
            </div>

            {/* Expenses */}
            <div>
              <div className="px-6 py-2 bg-amber-50 border-b border-amber-100">
                <span className="text-[11px] font-black uppercase tracking-widest text-amber-700">
                  {isAr ? 'المصروفات' : 'EXPENSES'}
                </span>
              </div>
              {expenseLines.map(l => (
                <div key={l.code} className={cn('flex items-center justify-between px-6 py-3 hover:bg-surface-elevated transition-colors', l.isSummary && 'bg-surface-elevated font-semibold')}>
                  <span className="text-sm text-slate-600 flex items-center gap-2" style={{ paddingInlineStart: `${16 + Math.max(0, l.level - 1) * 16}px` }}>
                    <span className="font-mono text-[10px] text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">{l.code}</span>
                    {isAr ? l.nameAr : l.nameEn}
                  </span>
                  <span className="tabular-nums font-mono text-sm font-semibold text-red-600">
                    ({formatCurrency(l.halalas, fmtLocale)})
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between px-6 py-3 bg-amber-50/40">
                <span className="text-sm font-bold text-slate-900 ps-4">{isAr ? 'إجمالي المصروفات' : 'Total Expenses'}</span>
                <span className="tabular-nums font-mono text-sm font-black text-red-600">({formatCurrency(totalExpense, fmtLocale)})</span>
              </div>
            </div>

            {/* Gross Profit line */}
            <div className="flex items-center justify-between px-6 py-3.5 bg-sky-50/60">
              <span className="text-sm font-bold text-sky-800 ps-4">{isAr ? 'مجمل الربح (الإيرادات − تكلفة الخدمات)' : 'Gross Profit (Revenue − Cost of Services)'}</span>
              <span className={cn('tabular-nums font-mono text-sm font-black', grossProfit >= 0 ? 'text-sky-700' : 'text-red-700')}>
                {grossProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(grossProfit), fmtLocale)}{grossProfit < 0 ? ')' : ''}
              </span>
            </div>
          </div>
        )}

        {/* Net Profit footer */}
        <div className={cn('px-6 py-5 border-t-2 flex items-center justify-between print:break-inside-avoid',
          netProfit >= 0 ? 'bg-gradient-to-r from-emerald-50 to-white border-emerald-300' : 'bg-gradient-to-r from-red-50 to-white border-red-300')}>
          <div>
            <p className={cn('text-[11px] font-black uppercase tracking-widest mb-1', netProfit >= 0 ? 'text-emerald-600' : 'text-red-600')}>
              {netProfit < 0 ? (isAr ? 'صافي الخسارة' : 'Net loss') : (isAr ? 'صافي الربح' : 'Net profit')}
            </p>
            <p className={cn('text-xs', netProfit >= 0 ? 'text-emerald-600' : 'text-red-600')}>
              {netMargin >= 0 ? '+' : ''}{netMargin}% {isAr ? 'هامش الربح الصافي' : 'net profit margin'}
            </p>
          </div>
          <p className={cn('text-3xl font-black tabular-nums', netProfit >= 0 ? 'text-emerald-700' : 'text-red-700')}>
            {netProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(netProfit), fmtLocale)}{netProfit < 0 ? ')' : ''}
          </p>
        </div>
      </Card>
      </>}
    </div>
  );
}

interface VATBoxDef {
  box: string;
  labelAr: string;
  labelEn: string;
  noteAr: string;
  noteEn: string;
  base: number;
  vat: number;
  rate?: '15%' | '0%' | 'exempt' | 'reverse';
  highlight: 'output' | 'input' | 'net-due';
}

const VAT_RATE_BADGES: Record<string, string> = {
  '15%': 'bg-red-100 text-red-700',
  '0%': 'bg-sky-100 text-sky-700',
  exempt: 'bg-slate-100 text-slate-500',
};

function VATBoxRow({ box, isAr, fmtLocale }: { box: VATBoxDef; isAr: boolean; fmtLocale: string }) {
  const rateBadge = box.rate ? (VAT_RATE_BADGES[box.rate] ?? '') : '';
  const dotColor = box.highlight === 'output' ? 'bg-brand-600' : box.highlight === 'input' ? 'bg-sky-600' : 'bg-emerald-600';
  return (
    <div className="border-b border-slate-100 last:border-0 p-4 print:break-inside-avoid">
      <div className="flex items-start gap-3">
        <span className={cn('w-8 h-8 rounded-full flex items-center justify-center text-xs font-black flex-shrink-0 mt-0.5 text-white', dotColor)}>{box.box}</span>
        <div className="flex-1 min-w-0">
          <div className="flex items-start gap-2 flex-wrap mb-0.5">
            <p className="text-sm font-semibold text-slate-900 flex-1">{isAr ? box.labelAr : box.labelEn}</p>
            {box.rate ? <span className={cn('text-[10px] font-bold px-2 py-0.5 rounded-full flex-shrink-0', rateBadge)}>{box.rate}</span> : null}
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed mb-2">{isAr ? box.noteAr : box.noteEn}</p>
          <div className="flex items-center gap-6 pt-2 border-t border-slate-100">
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide mb-0.5">{isAr ? 'الوعاء الضريبي' : 'Tax Base'}</p>
              <p className="text-sm font-mono tabular-nums font-semibold text-slate-700">{box.base !== 0 ? formatCurrency(box.base, fmtLocale) : <span className="text-slate-300">—</span>}</p>
            </div>
            <div>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide mb-0.5">{isAr ? 'مبلغ الضريبة' : 'VAT Amount'}</p>
              <p className={cn('text-sm font-mono tabular-nums font-bold', box.box === '13' ? 'text-emerald-700 text-base' : 'text-slate-900')}>
                {box.vat !== 0 ? formatCurrency(box.vat, fmtLocale) : <span className="text-slate-300">—</span>}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ReportDepthSelect({ value, onChange, isAr }: {
  value: CoaReportDepth;
  onChange: (value: CoaReportDepth) => void;
  isAr: boolean;
}) {
  return (
    <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
      <span>{isAr ? 'مستوى العرض' : 'Display depth'}</span>
      <select
        value={value}
        onChange={event => onChange(event.target.value === 'all' ? 'all' : Number(event.target.value) as 3 | 4)}
        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-brand-500"
      >
        <option value="3">{isAr ? 'المستوى 3 — قوائم' : 'Level 3 — statements'}</option>
        <option value="4">{isAr ? 'المستوى 4 — إداري' : 'Level 4 — management'}</option>
        <option value="all">{isAr ? 'كل المستويات — تفصيلي' : 'All levels — detailed'}</option>
      </select>
    </label>
  );
}

function VATSection({ title, boxes, accentBg, accentBorder, isAr, fmtLocale }: {
  title: string;
  boxes: VATBoxDef[];
  accentBg: string;
  accentBorder: string;
  isAr: boolean;
  fmtLocale: string;
}) {
  return (
    <div className={cn('rounded-xl border overflow-hidden', accentBorder)}>
      <div className={cn('px-5 py-3', accentBg)}><h3 className="text-xs font-black uppercase tracking-widest text-slate-700">{title}</h3></div>
      {boxes.map((box) => <VATBoxRow key={box.box} box={box} isAr={isAr} fmtLocale={fmtLocale} />)}
    </div>
  );
}

// ─── VAT Return Tab ───────────────────────────────────────────────────────────

function VATReturnTab({ isAr, fmtLocale, vatRange, onVatRangeChange, onOutputReady }: {
  isAr: boolean; fmtLocale: string;
  vatRange: VatDateRange; onVatRangeChange: (r: VatDateRange) => void; onOutputReady?: ReportReadyChange;
}) {
  const [data, setData] = useState<VatReturnData | null>(null);
  const [loadingVat, setLoadingVat] = useState(true);
  const [vatError, setVatError] = useState('');
  const rangeIssue = reportRangeIssue(vatRange.from, vatRange.to);
  const ready = !rangeIssue && !loadingVat && !vatError && !!data && data.period.from === vatRange.from && data.period.to === vatRange.to;
  useReportReadiness(ready, onOutputReady);
  function editRange(next: VatDateRange) { if (next.from === vatRange.from && next.to === vatRange.to) return; onOutputReady?.(false); onVatRangeChange(next); }

  useEffect(() => {
    let cancelled = false;
    setVatError('');
    setData(null);
    if (reportRangeIssue(vatRange.from, vatRange.to)) { setLoadingVat(false); return; }
    setLoadingVat(true);
    apiFetch<VatReturnData & { error?: string }>(`/api/reports/vat-return?from=${vatRange.from}&to=${vatRange.to}`)
      .then((response) => {
        if (cancelled) return;
        if (response.error) throw new Error(response.error);
        setData(response);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setData(null);
          setVatError(reportReadMessage(error,isAr));
        }
      })
      .finally(() => { if (!cancelled) setLoadingVat(false); });
    return () => { cancelled = true; };
  }, [vatRange.from, vatRange.to, isAr]);

  const standardBase = data?.summary.standardRatedSales ?? 0;
  const standardVat = data?.summary.outputVat ?? 0;
  const zeroBase = data?.summary.zeroRatedSales ?? 0;
  const exemptBase = data?.summary.exemptSales ?? 0;
  const inputVat = data?.summary.inputVat ?? 0;
  const totalBase = standardBase + zeroBase + exemptBase;
  const totalVat = standardVat;
  const netVat = data?.summary.netVatPayable ?? 0;

  const activePreset = VAT_QUICK_PERIODS.find(p => p.from === vatRange.from && p.to === vatRange.to);

  const vatBoxes: VATBoxDef[] = [
    { box: '1', highlight: 'output', rate: '15%',
      labelAr: 'الإمدادات الخاضعة للضريبة بالسعر القياسي (15%)',
      labelEn: 'Standard Rated Domestic Supplies (15%)',
      noteAr: 'الفواتير الضريبية المسجلة',
      noteEn: 'VAT-registered tax invoices',
      base: standardBase, vat: standardVat },
    { box: '2', highlight: 'output', rate: '0%',
      labelAr: 'الإمدادات الخاضعة للضريبة بالسعر الصفري (0%)',
      labelEn: 'Zero-Rated Supplies (0%)',
      noteAr: 'بنود مصنفة بالنسبة الصفرية',
      noteEn: 'Items explicitly classified as zero-rated',
      base: zeroBase, vat: 0 },
    { box: 'E', highlight: 'output',
      labelAr: 'المبيعات المعفاة', labelEn: 'Exempt sales',
      noteAr: 'بنود مصنفة معفاة', noteEn: 'Items classified as exempt', base: exemptBase, vat: 0 },
    { box: '6', highlight: 'output',
      labelAr: 'إجمالي المبيعات المصنفة داخل النطاق',
      labelEn: 'Classified in-scope sales',
      noteAr: 'الأساسية والصفرية والمعفاة',
      noteEn: 'Standard, zero-rated and exempt sales',
      base: totalBase, vat: totalVat },
    { box: '11', highlight: 'net-due',
      labelAr: 'إجمالي ضريبة المبيعات المستحقة',
      labelEn: 'Total Output VAT Due',
      noteAr: 'مجموع ضريبة المخرجات',
      noteEn: 'Sum of output VAT',
      base: 0, vat: totalVat },
    { box: '7', highlight: 'input',
      labelAr: 'ضريبة المدخلات القابلة للاسترداد',
      labelEn: 'Deductible Input VAT',
      noteAr: 'صافي حركة حساب ضريبة المدخلات 1230 بعد العكس',
      noteEn: 'Net movement on input VAT account 1230 after reversals',
      base: 0, vat: inputVat },
    { box: '13', highlight: 'net-due',
      labelAr: 'صافي ضريبة القيمة المضافة المستحقة',
      labelEn: 'Net VAT Due',
      noteAr: 'المبلغ المستحق للدفع لهيئة الزكاة والضريبة والجمارك',
      noteEn: 'Amount payable to ZATCA',
      base: 0, vat: netVat },
  ];

  const outputBoxes = vatBoxes.filter(b => b.highlight === 'output');
  const inputBoxes  = vatBoxes.filter(b => b.highlight === 'input');
  const netBoxes    = vatBoxes.filter(b => b.highlight === 'net-due');

  const selector = (
    <div className="rounded-xl border-2 border-brand-200 bg-brand-50 p-4 space-y-3">
      <div className="flex items-center gap-2 text-brand-700">
        <Stamp size={20} />
        <div>

          <p className="text-xs text-brand-600">{isAr ? 'مسودة — للمراجعة؛ اعتماد المحاسب قبل التقديم' : 'Draft — review and accountant approval before filing'}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 print:hidden">
        {VAT_QUICK_PERIODS.map(p => (
          <button key={p.id} onClick={() => editRange({ from: p.from, to: p.to })}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-bold transition-colors',
              activePreset?.id === p.id ? 'bg-brand-600 text-white' : 'bg-white border border-brand-200 text-brand-700 hover:bg-brand-100')}>
            {isAr ? p.labelAr : p.labelEn}
          </button>
        ))}
      </div>
      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 print:hidden">
        <Calendar size={14} className="text-brand-600 flex-shrink-0 hidden sm:block" />
        <div className="flex items-center gap-2 flex-wrap">
          <div>
            <label className="text-[10px] font-bold text-brand-700 block mb-0.5">{isAr ? 'من تاريخ' : 'From'}</label>
            <input type="date" lang={isAr ? 'ar' : 'en'} dir="ltr" aria-invalid={!!rangeIssue} value={vatRange.from} onChange={e => editRange({ ...vatRange, from: e.target.value })}
              className="border border-brand-200 rounded-lg px-3 py-1.5 text-sm text-brand-900 bg-white focus:outline-none focus:ring-2 focus:ring-brand-400" />
          </div>
          <span className="text-brand-400 mt-4 hidden sm:block">—</span>
          <div>
            <label className="text-[10px] font-bold text-brand-700 block mb-0.5">{isAr ? 'إلى تاريخ' : 'To'}</label>
            <input type="date" lang={isAr ? 'ar' : 'en'} dir="ltr" aria-invalid={!!rangeIssue} value={vatRange.to} onChange={e => editRange({ ...vatRange, to: e.target.value })}
              className="border border-brand-200 rounded-lg px-3 py-1.5 text-sm text-brand-900 bg-white focus:outline-none focus:ring-2 focus:ring-brand-400" />
          </div>
        </div>
      </div>
      <ReportRangeFeedback from={vatRange.from} to={vatRange.to} isAr={isAr} />
      {!rangeIssue && <p className="text-xs text-content-secondary">{isAr ? 'الفترة المختارة: ' : 'Selected period: '}<time dateTime={vatRange.from}>{formatDate(vatRange.from, fmtLocale)}</time> — <time dateTime={vatRange.to}>{formatDate(vatRange.to, fmtLocale)}</time></p>}
    </div>
  );
  if (rangeIssue) return <div>{selector}</div>;
  if (loadingVat || vatError || !data || data.period.from !== vatRange.from || data.period.to !== vatRange.to) {
    return <div className="space-y-6">
      {selector}
      {vatError
        ? <Card><p role="alert" className="text-red-600 text-sm py-6 text-center">{vatError}</p></Card>
        : <LoadingPane />}
    </div>;
  }

  return (
    <div className="space-y-6">
      {ready && <FinancialReportHeader id="vat" isAr={isAr} period={{kind:"range",...vatRange}} />}
      {data.summary.unclassifiedCount > 0 && <p role="alert" className="text-amber-800 bg-amber-50 rounded-lg p-3">
        {isAr ? 'مستندات تحتاج مراجعة التصنيف الضريبي قبل اعتماد الإقرار' : 'Documents needing tax classification review before filing'}
        {' · '}{data.summary.unclassifiedCount}{' · '}{formatCurrency(data.summary.unclassifiedSales, fmtLocale)}
      </p>}
      {data.summary.outOfScopeSales !== 0 && <p className="text-sm">
        {isAr ? 'مبيعات خارج النطاق' : 'Out-of-scope sales'}{' · '}{formatCurrency(data.summary.outOfScopeSales, fmtLocale)}
      </p>}
      {selector}
      {data.purchases.unmatchedCount > 0 && <p role="alert" className="text-amber-800 bg-amber-50 rounded-lg p-3">
        {isAr ? 'سندات صرف بلا قيد مرحّل مطابق في الفترة' : 'Vouchers without a matching posted journal in this period'}
        {' · '}{data.purchases.unmatchedCount}
      </p>}
      {data.purchases.inputVatDifference !== 0 && <p role="alert" className="text-amber-800 bg-amber-50 rounded-lg p-3">
        {isAr ? 'راجع الفرق بين ضريبة المدخلات وقيود سندات الصرف' : 'Review the difference between input VAT and voucher journals'}
        {' · '}{formatCurrency(data.purchases.inputVatDifference, fmtLocale)}
      </p>}
      {!data.reconciliation.reconciled && (
        <div className="flex items-start gap-3 px-4 py-3 bg-amber-50 border border-amber-300 rounded-xl text-sm text-amber-800">
          <AlertCircle size={18} className="flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">{isAr ? 'يوجد فرق يحتاج مراجعة قبل اعتماد الإقرار' : 'A difference requires review before filing'}</p>
            <p className="text-xs mt-0.5">
              {isAr ? 'الفرق بين الفواتير ودفتر الحسابات: ' : 'Invoice-to-ledger difference: '}
              {formatCurrency(data.reconciliation.difference, fmtLocale)}
            </p>
          </div>
        </div>
      )}

      <VATSection title={isAr ? 'القسم الأول — المبيعات وضريبة المخرجات' : 'Part I — Sales & Output VAT'}
        boxes={outputBoxes} accentBg="bg-brand-50" accentBorder="border-brand-200" isAr={isAr} fmtLocale={fmtLocale} />

      <VATSection title={isAr ? 'القسم الثاني — المشتريات وضريبة المدخلات' : 'Part II — Purchases & Input VAT'}
        boxes={inputBoxes} accentBg="bg-sky-50" accentBorder="border-sky-200" isAr={isAr} fmtLocale={fmtLocale} />

      <VATSection title={isAr ? 'القسم الثالث — صافي ضريبة القيمة المضافة المستحقة' : 'Part III — Net VAT Due'}
        boxes={netBoxes} accentBg="bg-emerald-50" accentBorder="border-emerald-200" isAr={isAr} fmtLocale={fmtLocale} />

      {/* Summary + submit */}
      <Card>
        <h3 className="text-sm font-bold text-slate-900 mb-4">{isAr ? 'ملخص الإقرار' : 'Return Summary'}</h3>
        <div className="space-y-3">
          <div className="flex items-center justify-between text-sm border-b border-slate-100 pb-3">
            <span className="text-slate-600">{isAr ? 'إجمالي ضريبة المخرجات (15%)' : 'Total Output VAT (15%)'}</span>
            <span className="font-bold font-mono tabular-nums text-red-600">{formatCurrency(standardVat, fmtLocale)}</span>
          </div>
          <div className="flex items-center justify-between text-sm border-b border-slate-100 pb-3">
            <span className="text-slate-600">{isAr ? 'وعاء ضريبي بالسعر القياسي' : 'Standard Rated Tax Base'}</span>
            <span className="font-bold font-mono tabular-nums text-slate-700">{formatCurrency(standardBase, fmtLocale)}</span>
          </div>
          <div className="flex items-center justify-between text-sm border-b border-slate-100 pb-3">
            <span className="text-slate-600">{isAr ? 'إمدادات بالسعر الصفري' : 'Zero-Rated Supplies'}</span>
            <span className="font-bold font-mono tabular-nums text-slate-700">{formatCurrency(zeroBase, fmtLocale)}</span>
          </div>
          <div className="flex items-center justify-between text-sm border-b border-slate-100 pb-3">
            <span className="text-slate-600">{isAr ? 'صافي ضريبة المدخلات' : 'Net Input VAT'}</span>
            <span className="font-bold font-mono tabular-nums text-sky-700">{formatCurrency(inputVat, fmtLocale)}</span>
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-base font-black text-slate-900">{isAr ? 'صافي ضريبة القيمة المضافة المستحقة' : 'Net VAT Payable'}</span>
            <span className="text-xl font-black text-emerald-700 tabular-nums font-mono">
              {formatCurrency(netVat, fmtLocale)}
            </span>
          </div>
        </div>


      </Card>
    </div>
  );
}

// ─── Balance Sheet Tab ────────────────────────────────────────────────────────

function BalanceSheetAccountRow({ account, isAr, fmtLocale }: {
  account: CoaAmountRow;
  isAr: boolean;
  fmtLocale: string;
}) {
  return (
    <div className={cn('flex items-center justify-between px-5 py-2.5 border-b border-slate-100 last:border-0 hover:bg-surface-elevated transition-colors', account.isSummary && 'bg-surface-elevated font-semibold')}>
      <span className="text-sm text-slate-700 flex items-center gap-2" style={{ paddingInlineStart: `${Math.max(0, account.level - 1) * 16}px` }}>
        <span className="font-mono text-[10px] text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">{account.code}</span>
        {isAr ? account.nameAr : (account.nameEn || account.nameAr)}
      </span>
      <span className="text-sm font-mono tabular-nums text-slate-800">{formatCurrency(account.amount, fmtLocale)}</span>
    </div>
  );
}

interface SheetLine {
  code: string;
  nameAr: string;
  nameEn: string | null;
  balance: number;
  synthetic?: boolean;
}

interface SheetData {
  asOf: string;
  accounts: CoaHierarchyAccount[];
  assets: SheetLine[];
  liabilities: SheetLine[];
  equity: SheetLine[];
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  totalLiabilitiesAndEquity: number;
  netProfit: number;
  balanced: boolean;
}

function BalanceSheetTab({ isAr, fmtLocale, onOutputReady }: { isAr: boolean; fmtLocale: string; onOutputReady?: ReportReadyChange }) {
  const [reportDepth, setDepth] = useState<CoaReportDepth>(() => readReportDepth('bs'));
  function setReportDepth(value: CoaReportDepth) { setDepth(value); writeReportQuery({ bsDepth: String(value) }); }
  const [asOf, setAsOf] = useState(() => readReportAsOf('bs', todayIsoDate()));
  const [result, setResult] = useState<{ date: string; data: SheetData | null } | null>(null);
  useEffect(() => {
    if (!asOf) return;
    let cancelled = false;
    setResult(null);
    apiFetch<SheetData>(`/api/reports/balance-sheet?asOf=${asOf}`)
      .then(data => { if (!cancelled) setResult({ date: asOf, data }); })
      .catch(() => { if (!cancelled) setResult({ date: asOf, data: null }); });
    return () => { cancelled = true; };
  }, [asOf]);
  const data = result?.date === asOf ? result.data : null;
  const sections = useMemo(() => {
    if (!data) return null;
    const known = new Set(data.accounts.map(a => a.code));
    function project(type: 'asset' | 'liability' | 'equity', lines: SheetLine[]) {
      const direct = lines.filter(line => !line.synthetic);
      const missing = direct.filter(line => !known.has(line.code)).map(line => ({
        id: 'unmapped-' + line.code, code: line.code, nameAr: line.nameAr, nameEn: line.nameEn,
        type, parentId: null, level: 1, allowDirectEntry: true,
      }));
      return rollupAccountAmounts([...data!.accounts.filter(a => a.type === type), ...missing],
        new Map(direct.map(line => [line.code, line.balance])), reportDepth);
    }
    return {
      assetAccounts: project('asset', data.assets),
      liabilityAccounts: project('liability', data.liabilities),
      equityAccounts: project('equity', data.equity),
    };
  }, [data, reportDepth]);
  const picker = (
    <label className="flex items-center gap-2 text-sm text-slate-600">
      {isAr ? 'كما في تاريخ' : 'As of'}
      <input type="date" lang={isAr ? 'ar' : 'en'} dir="ltr" value={asOf} onChange={e => { if (e.target.value) writeReportQuery({ bsAsOf: e.target.value }); setAsOf(e.target.value); }} className="rounded-lg border px-3 py-2" />
    </label>
  );
  const ready = !!data && !!sections;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput('standard', isAr, `${asOf}/${reportDepth}`, ready);
  if (!data || !sections) return <div className="space-y-4">{picker}
    {asOf && result?.date !== asOf ? <LoadingPane /> :
      <p className="text-sm text-red-600">{isAr ? 'تعذّر عرض قائمة المركز المالي لهذا التاريخ' : 'Statement of Financial Position unavailable for this date'}</p>}
  </div>;
  const { assetAccounts, liabilityAccounts, equityAccounts } = sections;
  const { totalAssets, totalLiabilities, netProfit, totalLiabilitiesAndEquity: totalLiabEquity, balanced } = data;
  const totalEquity = data.totalEquity - netProfit;

  function handleExport() {
    const accountRows = (classification: string, rows: CoaAmountRow[]) => rows.map(account => [
      classification,
      account.code,
      isAr ? account.nameAr : (account.nameEn || account.nameAr),
      account.level,
      account.isSummary ? (isAr ? 'تجميعي' : 'Summary') : (isAr ? 'ترحيلي' : 'Posting'),
      account.amount / 100,
    ]);
    downloadCSV([
      [reportTitle('bs', isAr)],
      [isAr ? 'كما في تاريخ' : 'As of date', asOf],
      [isAr ? 'مستوى عرض الحسابات' : 'Account display depth', reportDepth === 'all' ? (isAr ? 'الكل' : 'All') : reportDepth],
      isAr
        ? ['التصنيف', 'الكود', 'الحساب', 'المستوى', 'نوع السطر', 'الرصيد (ر.س)']
        : ['Classification', 'Code', 'Account', 'Level', 'Row Type', 'Balance (SAR)'],
      ...accountRows(isAr ? 'أصول' : 'Assets', assetAccounts),
      ...accountRows(isAr ? 'التزامات' : 'Liabilities', liabilityAccounts),
      ...accountRows(isAr ? 'حقوق ملكية' : 'Equity', equityAccounts),
      [isAr ? 'حقوق ملكية' : 'Equity', '', isAr ? 'الربح / الخسارة غير المقفلة' : 'Unclosed profit / loss', '', '', netProfit / 100],
      [isAr ? 'الإجمالي' : 'Total', '', isAr ? 'إجمالي الأصول' : 'Total assets', '', '', totalAssets / 100],
      [isAr ? 'الإجمالي' : 'Total', '', isAr ? 'إجمالي الالتزامات' : 'Total liabilities', '', '', totalLiabilities / 100],
      [isAr ? 'الإجمالي' : 'Total', '', isAr ? 'إجمالي حقوق الملكية شامل النتيجة غير المقفلة' : 'Total equity including unclosed result', '', '', data!.totalEquity / 100],
      [isAr ? 'الإجمالي' : 'Total', '', isAr ? 'إجمالي الالتزامات وحقوق الملكية' : 'Total liabilities and equity', '', '', totalLiabEquity / 100],
    ], reportFileName('bs', isAr, asOf));
  }


  return (
    <div className="space-y-6">
      <div className="flex justify-end items-center gap-2 flex-wrap">
        {picker}
        <ReportDepthSelect value={reportDepth} onChange={setReportDepth} isAr={isAr} />
        <button onClick={handleExport}
          className="inline-flex items-center gap-1.5 text-xs text-slate-500 hover:text-slate-700 border border-slate-200 rounded-lg px-3 py-1.5 hover:bg-slate-50 transition-colors">
          <Download size={13} />{isAr ? 'تصدير CSV' : 'Export CSV'}
        </button>
      </div>
      <FinancialReportHeader id="bs" isAr={isAr} period={{kind:"asOf",asOf}} details={[`${isAr?'مستوى عرض الحسابات':'Account display depth'}: ${reportDepth==='all'?(isAr?'الكل':'All'):reportDepth}`]} />
      {/* Summary chips */}
      <div data-print-redundant data-balance-sheet-kpis className="grid grid-cols-1 sm:grid-cols-3 gap-4 print:hidden">
        {[
          { labelAr: 'إجمالي الأصول',        labelEn: 'Total Assets',       amount: totalAssets,      bg: 'bg-brand-600', text: 'text-white' },
          { labelAr: 'إجمالي الالتزامات',        labelEn: 'Total Liabilities',  amount: totalLiabilities, bg: 'bg-red-600',   text: 'text-white' },
          { labelAr: 'إجمالي حقوق الملكية',  labelEn: 'Total Equity',       amount: totalEquity + netProfit, bg: 'bg-purple-600', text: 'text-white' },
        ].map(s => (
          <div key={s.labelEn} className={`${s.bg} ${s.text} rounded-2xl p-5 shadow-sm`}>
            <p className="text-xs font-bold uppercase tracking-widest opacity-75 mb-1">{isAr ? s.labelAr : s.labelEn}</p>
            <p className="text-2xl font-extrabold tabular-nums">{formatCurrency(s.amount, fmtLocale)}</p>
          </div>
        ))}
      </div>

      {/* Balance check */}
      <div className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${balanced ? 'bg-emerald-50 border-emerald-200 print:hidden' : 'bg-red-50 border-red-200'}`}>
        {balanced
          ? <CheckCircle2 size={18} className="text-emerald-600 flex-shrink-0" />
          : <AlertCircle  size={18} className="text-red-600 flex-shrink-0" />}
        <div>
          <p className={`text-sm font-bold ${balanced ? 'text-emerald-700' : 'text-red-700'}`}>
            {balanced
              ? (isAr ? 'المركز المالي متوازن' : 'Financial position balanced')
              : (isAr ? 'تحذير: المركز المالي غير متوازن' : 'Warning: Financial Position is out of balance')}
          </p>
          <MetricInfo isAr={isAr}>
          <p className="text-xs text-slate-500 mt-0.5">
            <bdi>{formatCurrency(totalAssets, fmtLocale)}</bdi> = <bdi>{formatCurrency(totalLiabilities, fmtLocale)}</bdi> + (<bdi>{formatCurrency(data.totalEquity, fmtLocale)}</bdi>)
          </p>
          <p className="text-xs text-content-secondary mt-1">
            {isAr ? 'حقوق الملكية قبل النتيجة + الربح / الخسارة غير المقفلة = إجمالي حقوق الملكية: ' : 'Equity before result + unclosed profit / loss = total equity: '}
            <bdi>{formatCurrency(totalEquity, fmtLocale)}</bdi> + (<bdi>{formatCurrency(netProfit, fmtLocale)}</bdi>) = <bdi>{formatCurrency(data.totalEquity, fmtLocale)}</bdi>
          </p>
          </MetricInfo>
        </div>
      </div>

      {totalAssets === 0 && totalLiabilities === 0 && totalEquity === 0 && netProfit === 0 ? (
        <p className="text-sm text-slate-400 text-center py-12">{isAr ? 'لا توجد أرصدة بعد — ابدأ بإنشاء الفواتير' : 'No balances yet — start by creating invoices'}</p>
      ) : (
        <div data-balance-sheet-sections className="space-y-4">
          {/* Assets side */}
          <div className="space-y-4">
            <Card className="balance-sheet-print-section" padding="none">
              <div className="px-5 py-3 border-b bg-brand-50 border-brand-200 flex items-center justify-between">
                <h3 className="text-sm font-bold text-brand-700">{isAr ? 'الأصول' : 'Assets'}</h3>
                <span className="text-sm font-extrabold tabular-nums text-brand-700">{formatCurrency(totalAssets, fmtLocale)}</span>
              </div>
              {assetAccounts.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-4">{isAr ? 'لا أرصدة' : 'No balances'}</p>
              ) : (
                assetAccounts.map(account => <BalanceSheetAccountRow key={account.id} account={account} isAr={isAr} fmtLocale={fmtLocale} />)
              )}
            </Card>
          </div>

          {/* Liabilities + Equity side */}
          <div className="space-y-4">
            <Card className="balance-sheet-print-section" padding="none">
              <div className="px-5 py-3 border-b bg-red-50 border-red-200 flex items-center justify-between">
                <h3 className="text-sm font-bold text-red-700">{isAr ? 'الالتزامات' : 'Liabilities'}</h3>
                <span className="text-sm font-extrabold tabular-nums text-red-700">{formatCurrency(totalLiabilities, fmtLocale)}</span>
              </div>
              {liabilityAccounts.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-4">{isAr ? 'لا أرصدة' : 'No balances'}</p>
              ) : (
                liabilityAccounts.map(account => <BalanceSheetAccountRow key={account.id} account={account} isAr={isAr} fmtLocale={fmtLocale} />)
              )}
            </Card>

            <Card className="balance-sheet-print-section" padding="none">
              <div className="px-5 py-3 border-b bg-purple-50 border-purple-200 flex items-center justify-between">
                <h3 className="text-sm font-bold text-purple-700">{isAr ? 'حقوق الملكية' : 'Equity'}</h3>
                <span className="text-sm font-extrabold tabular-nums text-purple-700">{formatCurrency(totalEquity + netProfit, fmtLocale)}</span>
              </div>
              {equityAccounts.map(account => <BalanceSheetAccountRow key={account.id} account={account} isAr={isAr} fmtLocale={fmtLocale} />)}
              {/* Current period net profit */}
              <div className="flex items-center justify-between px-5 py-2.5 border-b border-slate-100 last:border-0 hover:bg-surface-elevated transition-colors">
                <span className={cn('text-sm flex items-center gap-2', netProfit >= 0 ? 'text-emerald-700' : 'text-red-700')}>
                  {isAr ? 'الربح / الخسارة غير المقفلة' : 'Unclosed profit / loss'}
                </span>
                <span className={cn('text-sm font-mono tabular-nums font-semibold', netProfit >= 0 ? 'text-emerald-700' : 'text-red-700')}>
                  {netProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(netProfit), fmtLocale)}{netProfit < 0 ? ')' : ''}
                </span>
              </div>
            </Card>
          </div>
          <div data-print-keep data-balance-sheet-final-total className="flex items-center justify-between gap-4 rounded-xl border-2 border-surface-border bg-surface-card px-5 py-4 font-bold text-content-primary">
            <span>{isAr?'إجمالي الالتزامات وحقوق الملكية':'Total liabilities and equity'}</span><bdi dir="ltr" className="font-mono tabular-nums">{formatCurrency(totalLiabEquity,fmtLocale)}</bdi>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Profitability Tab ────────────────────────────────────────────────────────


// ─── Booking Profitability Tab ────────────────────────────────────────────────

function ProfitabilityTab({ monthly, typeMix, loading, error, period, isAr, fmtLocale }: {
  monthly: MonthlyRow[]; typeMix: TypeMixRow[]; loading: boolean; error: boolean;
  period: ReportPeriod | null; isAr: boolean; fmtLocale: string;
}) {
  const totalRev = monthly.reduce((s, m) => s + m.rev, 0);
  const totalVat = monthly.reduce((s, m) => s + m.vat, 0);
  const totalRevenue = monthly.reduce((s, m) => s + m.revenue, 0);
  const totalExpenses = monthly.reduce((s, m) => s + m.expenses, 0);
  const totalNet = monthly.reduce((s, m) => s + m.netIncome, 0);
  const maxNet = Math.max(...monthly.map(m => Math.abs(m.netIncome)), 1);
  if (loading) return <LoadingPane />;
  if (error) return <ReportLoadError isAr={isAr} />;
  return (
    <div className="space-y-6">
      {period && <FinancialReportHeader id="profit" isAr={isAr} period={{kind:"range",...period}} />}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <KpiCard icon={<TrendingUp size={20} />} iconBg="bg-brand-50" iconColor="text-brand-600"
          label={isAr ? 'صافي الفواتير قبل الضريبة' : 'Net Invoices excl. VAT'} value={formatCurrency(totalRev, fmtLocale)} />
        <KpiCard icon={<Receipt size={20} />} iconBg="bg-amber-50" iconColor="text-amber-600"
          label={isAr ? 'صافي ضريبة المخرجات' : 'Net Output VAT'} value={formatCurrency(totalVat, fmtLocale)}
          sub={isAr ? 'بعد الإشعارات وقبل خصم ضريبة المدخلات' : 'After notes, before input VAT'} />
        <KpiCard icon={<Wallet size={20} />} iconBg="bg-sky-50" iconColor="text-sky-600"
          label={isAr ? 'إيرادات الشهر' : 'Accounting Revenue'} value={formatCurrency(totalRevenue, fmtLocale)} />
        <KpiCard icon={<Scale size={20} />} iconBg={totalNet >= 0 ? 'bg-emerald-50' : 'bg-red-50'}
          iconColor={totalNet >= 0 ? 'text-emerald-600' : 'text-red-600'}
          label={isAr ? 'صافي الربح / الخسارة' : 'Net Profit / Loss'} value={formatCurrency(totalNet, fmtLocale)}
          sub={isAr ? `المصروفات: ${formatCurrency(totalExpenses, fmtLocale)}` : `Expenses: ${formatCurrency(totalExpenses, fmtLocale)}`} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Card>
          <h2 className="text-base font-semibold text-slate-900 mb-5">{isAr ? 'الحجوزات حسب الخدمة' : 'Bookings by Service'}</h2>
          {typeMix.length === 0 ? <p className="text-sm text-slate-400 text-center py-8">{isAr ? 'لا توجد حجوزات بعد' : 'No bookings yet'}</p> :
            <div className="space-y-4">{typeMix.map(t => {
              const maxCount = Math.max(...typeMix.map(x => x.count), 1);
              return <div key={t.type}>
                <div className="flex items-center justify-between mb-1">
                  <span className="flex items-center gap-2 text-sm font-semibold"><span className={cn('w-2.5 h-2.5 rounded-full', t.dot)} />{isAr ? t.nameAr : t.nameEn}</span>
                  <span className="text-sm font-bold">{reportCount(t.count, 'booking', isAr)} · {t.pct}%</span>
                </div>
                <div className="h-2 bg-slate-100 rounded-full overflow-hidden"><div className={cn('h-full rounded-full', t.color)} style={{ width: `${Math.round(t.count / maxCount * 100)}%` }} /></div>
              </div>;
            })}</div>}
        </Card>
        <Card>
          <h2 className="text-base font-semibold text-slate-900 mb-4">{isAr ? 'أداء الموظفين' : 'Employee Performance'}</h2>
          <p className="text-sm text-slate-400 text-center py-8">{isAr ? 'يُختبر ويُستكمل في مرحلة الموظفين المخصصة' : 'Covered in the dedicated employee audit stage'}</p>
        </Card>
      </div>
      {monthly.length > 0 && <Card>
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-base font-semibold text-slate-900">{isAr ? 'الاتجاه الشهري — صافي الربح / الخسارة' : 'Monthly Net Profit / Loss'}</h2>
        </div>
        <div className="space-y-3">{monthly.map(m => {
          const width = Math.round(Math.abs(m.netIncome) / maxNet * 100);
          return <div key={m.month} className="grid grid-cols-[80px_1fr_120px] gap-3 items-center">
            <span className="text-xs font-medium text-slate-500 text-end">{isAr ? m.nameAr : m.nameEn}</span>
            <div className="relative h-8 bg-slate-100 rounded-lg overflow-hidden">
              <div className={cn('absolute inset-y-0 start-0 rounded-lg', m.netIncome < 0 ? 'bg-red-500/20' : 'bg-emerald-500/20')} style={{ width: `${width}%` }} />
              <div className={cn('absolute start-0 h-1.5 top-1/2 -translate-y-1/2 ms-1 rounded-lg', m.netIncome < 0 ? 'bg-red-600' : 'bg-emerald-600')} style={{ width: `${width}%` }} />
            </div>
            <div className="text-end"><p className={cn('text-xs font-bold tabular-nums', m.netIncome < 0 ? 'text-red-700' : 'text-emerald-700')}>{formatCurrency(m.netIncome, fmtLocale)}</p>
              <p className="text-[10px] text-slate-400">{isAr ? 'من القيود المرحلة' : 'posted journals'}</p></div>
          </div>;
        })}</div>
      </Card>}
    </div>
  );
}

interface ProfitRow {
  groupKey:     string;
  label:        string;
  bookingCount: number;
  totalRevenue: number;
  totalCost:    number;
  totalProfit:  number;
  marginPct:    number;
}

interface ProfitTotals {
  totalRevenue: number;
  totalCost:    number;
  totalProfit:  number;
  marginPct:    number;
}

interface BookingPriceBasis {
  operationalGrossHalalas: number;
  operationalVatHalalas: number;
  cancelledGrossHalalas: number;
  cancelledVatHalalas: number;
}

function BookingProfitabilityTab({ isAr, fmtLocale, onOutputReady }: { isAr: boolean; fmtLocale: string; onOutputReady?: ReportReadyChange }) {
  const [groupBy, setGrouping] = useState<'serviceType' | 'employee' | 'month' | 'booking'>(() => { const value = typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('bookingGroup'); return ['employee','month','booking'].includes(value || '') ? value as 'employee' | 'month' | 'booking' : 'serviceType'; });
  function setGroupBy(value: 'serviceType' | 'employee' | 'month' | 'booking') { setGrouping(value); writeReportQuery({ bookingGroup: value }); }
  const [period, setPeriod] = useState<{ from: string; to: string } | null>(null);
  const [rows,    setRows]    = useState<ProfitRow[]>([]);
  const [totals,  setTotals]  = useState<ProfitTotals | null>(null);
  const [basis, setBasis] = useState<BookingPriceBasis | null>(null);
  const [loading, setLoading] = useState(true);
  const [err,     setErr]     = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setErr('');
    apiFetch<{ rows: ProfitRow[]; totals: ProfitTotals; priceBasis: BookingPriceBasis; from: string; to: string }>(`/api/reports/booking-profitability?groupBy=${groupBy}`, { signal: controller.signal })
      .then((d) => {
        if (controller.signal.aborted) return;
        setRows(d.rows ?? []);
        setTotals(d.totals ?? null);
        setBasis(d.priceBasis); setPeriod({ from: d.from, to: d.to });
      })
      .catch(() => { if (!controller.signal.aborted) setErr(isAr ? 'تعذّر تحميل البيانات' : 'Failed to load data'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [groupBy, isAr]);

  const ready = !loading && !err && !!period && !!totals && !!basis;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput('manager', isAr, groupBy + JSON.stringify(period), ready);
  function exportCsv() { if (!ready || !period || !basis) return; downloadCSV([
    [reportTitle('booking-profit', isAr)], [isAr ? 'الفترة' : 'Period', period.from, period.to],
    [isAr ? 'تجميع' : 'Grouping', groupBy], [isAr ? 'الضريبة المستبعدة' : 'Excluded VAT', basis.operationalVatHalalas / 100],
    isAr ? ['البند','الحجوزات','القيمة دون الضريبة','التكلفة','الربح','الهامش %'] : ['Item','Bookings','Value excl. VAT','Cost','Profit','Margin %'],
    ...rows.map(row => [row.groupKey, row.bookingCount, row.totalRevenue / 100, row.totalCost / 100, row.totalProfit / 100, row.marginPct]),
  ], reportFileName('booking-profit', isAr, `${groupBy}-${period.from}-${period.to}`)); }
  const GROUP_OPTIONS = [
    { id: 'serviceType' as const, labelAr: 'نوع الخدمة', labelEn: 'Service Type' },
    { id: 'employee'   as const, labelAr: 'الموظف',      labelEn: 'Employee' },
    { id: 'month'      as const, labelAr: 'الشهر',       labelEn: 'Month' },
    { id: 'booking'    as const, labelAr: 'الحجز',       labelEn: 'Booking' },
  ];

  return (
    <div className="space-y-5">
      {ready && period && <FinancialReportHeader id="booking-profit" isAr={isAr} period={{kind:"range",...period}} />}
      {period && ready && <p className="text-sm text-content-secondary">{formatDate(period.from, fmtLocale)} — {formatDate(period.to, fmtLocale)}</p>}
      <button className="print:hidden rounded-lg border p-2" disabled={!ready} onClick={exportCsv}>{isAr ? 'تصدير CSV' : 'Export CSV'}</button>
      {!loading && !err && basis && (
        <Card className="space-y-2">
          <p className="text-sm">{isAr
            ? 'ربحية الحجوزات تقدير تشغيلي قبل الضريبة مشتق من أسعار الحجوزات وتكاليفها. تظهر نتيجة الإشعارات الدائنة والمبيعات اليدوية في قائمة الدخل.'
            : 'Booking profitability is an operational estimate before VAT, based on booked prices and costs. The income statement includes posted credits and direct sales.'}</p>
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            {[
              [isAr ? 'قيمة الحجوزات النشطة شاملة الضريبة' : 'Active booking value including VAT', basis.operationalGrossHalalas],
              [isAr ? 'ضريبة الحجوزات النشطة' : 'VAT on active bookings', basis.operationalVatHalalas],
              [isAr ? 'قيمة الحجوزات النشطة دون الضريبة' : 'Active booking value excluding VAT', basis.operationalGrossHalalas - basis.operationalVatHalalas],
              [isAr ? 'ضريبة الحجوزات الملغاة المستبعدة' : 'Excluded VAT on cancelled bookings', basis.cancelledVatHalalas],
            ].map(([label, value]) => <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-bold tabular-nums">{formatCurrency(Number(value), fmtLocale)}</dd></div>)}
          </dl>
        </Card>
      )}
      {/* Group-by selector */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm font-medium text-slate-600">{isAr ? 'التجميع حسب:' : 'Group by:'}</span>
        {GROUP_OPTIONS.map(opt => (
          <button
            key={opt.id}
            onClick={() => setGroupBy(opt.id)}
            className={cn(
              'px-3 py-1.5 text-sm rounded-lg border font-medium transition-colors',
              groupBy === opt.id
                ? 'border-brand-500 bg-brand-50 text-brand-700'
                : 'border-slate-200 text-slate-500 hover:bg-slate-50',
            )}
          >
            {isAr ? opt.labelAr : opt.labelEn}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingPane />
      ) : err ? (
        <Card><p className="text-red-600 text-sm py-4 text-center">{err}</p></Card>
      ) : rows.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-400 text-center py-10">
            {isAr ? 'لا توجد بيانات حجوزات بعد' : 'No booking data yet'}
          </p>
        </Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  <th className="py-3 pe-4 text-start">{isAr ? 'التصنيف' : 'Group'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'الحجوزات' : 'Bookings'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'قيمة الحجز دون الضريبة' : 'Booking value excluding VAT'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'التكلفة' : 'Cost'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'الربح الإجمالي' : 'Gross Profit'}</th>
                  <th className="py-3 ps-3 text-end">{isAr ? 'الهامش' : 'Margin'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {rows.map(r => (
                  <tr key={r.groupKey} className="hover:bg-surface-elevated transition-colors">
                    <td className="py-3 pe-4 font-medium text-slate-800">{groupBy === 'serviceType' ? bookingServiceName({ serviceType: r.groupKey }, isAr) : r.label || r.groupKey}</td>
                    <td className="py-3 px-3 text-end text-slate-600 tabular-nums">{r.bookingCount}</td>
                    <td className="py-3 px-3 text-end text-slate-700 tabular-nums font-medium">{formatCurrency(r.totalRevenue, fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-slate-500 tabular-nums">{formatCurrency(r.totalCost, fmtLocale)}</td>
                    <td className={cn('py-3 px-3 text-end tabular-nums font-semibold', r.totalProfit >= 0 ? 'text-emerald-700' : 'text-red-600')}>
                      {r.totalProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(r.totalProfit), fmtLocale)}{r.totalProfit < 0 ? ')' : ''}
                    </td>
                    <td className="py-3 ps-3 text-end">
                      <span className={cn(
                        'text-xs font-bold px-2 py-0.5 rounded-full',
                        r.marginPct >= 20 ? 'bg-emerald-50 text-emerald-700' :
                        r.marginPct >= 0  ? 'bg-amber-50 text-amber-700' :
                                            'bg-red-50 text-red-600',
                      )}>
                        {r.marginPct}%
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
              {totals && (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                    <td className="py-3 pe-4 text-slate-800">{isAr ? 'الإجمالي' : 'Total'}</td>
                    <td className="py-3 px-3 text-end text-slate-600 tabular-nums">
                      {rows.reduce((s, r) => s + r.bookingCount, 0)}
                    </td>
                    <td className="py-3 px-3 text-end text-slate-700 tabular-nums">{formatCurrency(totals.totalRevenue, fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-slate-500 tabular-nums">{formatCurrency(totals.totalCost, fmtLocale)}</td>
                    <td className={cn('py-3 px-3 text-end tabular-nums', totals.totalProfit >= 0 ? 'text-emerald-700' : 'text-red-600')}>
                      {totals.totalProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(totals.totalProfit), fmtLocale)}{totals.totalProfit < 0 ? ')' : ''}
                    </td>
                    <td className="py-3 ps-3 text-end">
                      <span className={cn(
                        'text-xs font-bold px-2 py-0.5 rounded-full',
                        totals.marginPct >= 20 ? 'bg-emerald-100 text-emerald-700' :
                        totals.marginPct >= 0  ? 'bg-amber-100 text-amber-700' :
                                                  'bg-red-100 text-red-600',
                      )}>
                        {totals.marginPct}%
                      </span>
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

// ─── Supplier Profitability Tab ───────────────────────────────────────────────

interface SupplierProfitRow {
  supplierId:   string | null;
  supplierName: string;
  paymentCount: number;
  bookingCount: number;
  totalRevenue: number;
  totalCost:    number;
  totalProfit:  number;
  marginPct:    number | null;
}

type SupplierCashTotals = Omit<ProfitTotals, 'marginPct'> & {marginPct?: number | null};

function SupplierProfitabilityTab({ isAr, fmtLocale, onOutputReady }: { isAr: boolean; fmtLocale: string; onOutputReady?: ReportReadyChange }) {
  const [range,setRange]=useState(()=>readReportRange('supplier',{from:`${todayIsoDate().slice(0,4)}-01-01`,to:`${todayIsoDate().slice(0,4)}-12-31`})!);
  const [period,setPeriod] = useState<ReportPeriod | null>(null);
  const [rows,    setRows]    = useState<SupplierProfitRow[]>([]);
  const [totals,  setTotals]  = useState<SupplierCashTotals | null>(null);
  const [loading, setLoading] = useState(true);
  const [err,     setErr]     = useState('');

  const rangeIssue=reportRangeIssue(range.from,range.to);
  useEffect(() => {
    let cancelled=false;setRows([]);setTotals(null);setPeriod(null);setErr('');
    if(reportRangeIssue(range.from,range.to)){setLoading(false);return;}
    setLoading(true);
    apiFetch<{ rows: SupplierProfitRow[]; totals: SupplierCashTotals; from: string; to: string }>(`/api/reports/supplier-profitability?from=${range.from}&to=${range.to}`)
      .then((d) => {
        if(cancelled)return;
        setRows(d.rows ?? []);
        setPeriod(d.from && d.to ? {from:d.from,to:d.to} : null);
        setTotals(d.totals ?? null);
      })
      .catch(() => {if(!cancelled)setErr(isAr ? 'تعذّر تحميل البيانات' : 'Failed to load data')})
      .finally(() => {if(!cancelled)setLoading(false)});
    return()=>{cancelled=true};
  }, [isAr,range.from,range.to]);

  const percentage = (value: number, difference: number) => supplierDifferencePercent(value, difference);
  const percentBadge = (value: number, difference: number) => {
    const result = percentage(value, difference);
    return <span title={result === null ? (isAr ? 'غير قابل للاحتساب: قيمة الحجوزات صفر' : 'Not calculable: booking value is zero') : undefined}
      className={cn('rounded-full px-2 py-0.5 text-xs font-bold', result === null ? 'bg-surface-elevated text-content-secondary' : result >= 20 ? 'bg-emerald-50 text-emerald-700' : result >= 0 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-600')}>
      {result === null ? '—' : result + '%'}
    </span>;
  };
  const ready = !rangeIssue && !loading && !err && !!totals && period?.from===range.from && period?.to===range.to;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput('manager', isAr, JSON.stringify(range), ready);
  function exportCsv() { if (!ready) return; downloadCSV([
    [reportTitle('supplier-profit', isAr)], [isAr?'من تاريخ':'From',period?.from||''],[isAr?'إلى تاريخ':'To',period?.to||''], [isAr ? 'نسبة الفرق = الفرق ÷ قيمة الحجوزات؛ الحقل الفارغ يعني أن المقام صفر.' : 'Difference % = difference / booking value; an empty percentage means a zero denominator.'], isAr ? ['المورد','المدفوعات','الحجوزات','قيمة الحجوزات','صافي مدفوعات المورد','فرق المبيعات والصرف','نسبة الفرق %'] : ['Supplier','Payments','Bookings','Booking value','Net supplier payments','Sales less net payments','Difference %'],
    ...rows.map(row => [row.supplierName, row.paymentCount, row.bookingCount, row.totalRevenue / 100, row.totalCost / 100, row.totalProfit / 100, percentage(row.totalRevenue, row.totalProfit) ?? '']),
    ...(totals ? [[isAr ? 'الإجمالي' : 'Total', '', '', totals.totalRevenue / 100, totals.totalCost / 100, totals.totalProfit / 100, percentage(totals.totalRevenue, totals.totalProfit) ?? '']] : []),
  ], reportFileName('supplier-profit', isAr, `${period?.from}-${period?.to}`)); }
  return (
    <div className="space-y-5">
      {ready && <FinancialReportHeader id="supplier-profit" isAr={isAr} period={period ? {kind:"range",...period} : undefined} />}
      <div className="flex flex-wrap items-end gap-3 print:hidden">{(['from','to'] as const).map(key=><label key={key} className="grid gap-1 text-sm text-content-secondary">{key==='from'?(isAr?'من تاريخ':'From'):(isAr?'إلى تاريخ':'To')}<input aria-label={key==='from'?(isAr?'من تاريخ':'From'):(isAr?'إلى تاريخ':'To')} type="date" dir="ltr" lang={isAr?'ar':'en'} className="rounded-lg border border-surface-border bg-surface-card px-3 py-2" value={range[key]} onChange={event=>{onOutputReady?.(false);const next={...range,[key]:event.target.value};setRange(next);writeReportRange('supplier',next);}}/></label>)}</div>
      <ReportRangeFeedback from={range.from} to={range.to} isAr={isAr}/>
      <button className="print:hidden rounded-lg border p-2" disabled={!ready} onClick={exportCsv}>{isAr ? 'تصدير CSV' : 'Export CSV'}</button>
      {rangeIssue ? null : loading ? (
        <LoadingPane />
      ) : err ? (
        <Card><p className="text-red-600 text-sm py-4 text-center">{err}</p></Card>
      ) : rows.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-400 text-center py-10">
            {isAr ? 'لا توجد مدفوعات موردين بعد' : 'No supplier payments yet'}
          </p>
        </Card>
      ) : (
        <Card>
          <MetricInfo isAr={isAr}><p className="mb-3 text-xs text-slate-500">{isAr?'هذا العرض يقارن قيمة الحجوزات المرتبطة بصافي حركات الصرف بما فيها المقدم والعكس؛ لا يمثل ربح دفتر الأستاذ أو تكلفة الاستحقاق.':'This view compares linked booking values with net supplier cash movements, including advances and reversals; it is not accrual profit.'}</p><p>{isAr ? 'نسبة الفرق = الفرق ÷ قيمة الحجوزات. عند قيمة صفر تظهر شرطة، لا نسبة صفرية.' : 'Difference % = difference / booking value. A zero value displays a dash, not zero percent.'}</p></MetricInfo><ReportTableRegion isAr={isAr} label={isAr ? 'الحجوزات وصافي مدفوعات الموردين' : 'Bookings and net supplier payments'}>
            <table className="w-full min-w-[640px] text-sm print:min-w-0">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  <th className="py-3 pe-4 text-start">{isAr ? 'المورد' : 'Supplier'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'الدفعات' : 'Payments'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'الحجوزات' : 'Bookings'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'قيمة الحجوزات' : 'Booking value'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'صافي المدفوع للمورد' : 'Net supplier payments'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'فرق المبيعات والصرف' : 'Sales less net payments'}</th>
                  <th className="py-3 ps-3 text-end">{isAr ? 'نسبة الفرق' : 'Difference %'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {rows.map(r => (
                  <tr key={(r.supplierId ?? 'unlinked') + ':' + r.supplierName} className="hover:bg-surface-elevated transition-colors">
                    <td className="py-3 pe-4 font-medium text-slate-800">{r.supplierName}</td>
                    <td className="py-3 px-3 text-end text-slate-500 tabular-nums">{r.paymentCount}</td>
                    <td className="py-3 px-3 text-end text-slate-500 tabular-nums">{r.bookingCount}</td>
                    <td className="py-3 px-3 text-end text-slate-700 tabular-nums font-medium">{formatCurrency(r.totalRevenue, fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-slate-500 tabular-nums">{formatCurrency(r.totalCost, fmtLocale)}</td>
                    <td className={cn('py-3 px-3 text-end tabular-nums font-semibold', r.totalProfit >= 0 ? 'text-emerald-700' : 'text-red-600')}>
                      {r.totalProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(r.totalProfit), fmtLocale)}{r.totalProfit < 0 ? ')' : ''}
                    </td>
                    <td className="py-3 ps-3 text-end">
                      {percentBadge(r.totalRevenue, r.totalProfit)}
                    </td>
                  </tr>
                ))}
              </tbody>
              {totals && (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                    <td className="py-3 pe-4 text-slate-800" colSpan={3}>{isAr ? 'الإجمالي' : 'Total'}</td>
                    <td className="py-3 px-3 text-end text-slate-700 tabular-nums">{formatCurrency(totals.totalRevenue, fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-slate-500 tabular-nums">{formatCurrency(totals.totalCost, fmtLocale)}</td>
                    <td className={cn('py-3 px-3 text-end tabular-nums', totals.totalProfit >= 0 ? 'text-emerald-700' : 'text-red-600')}>
                      {totals.totalProfit < 0 ? '(' : ''}{formatCurrency(Math.abs(totals.totalProfit), fmtLocale)}{totals.totalProfit < 0 ? ')' : ''}
                    </td>
                    <td className="py-3 ps-3 text-end">
                      {percentBadge(totals.totalRevenue, totals.totalProfit)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </ReportTableRegion>
          {(rows.some(row => row.totalRevenue === 0) || totals?.totalRevenue === 0) && <p className="mt-3 text-xs text-content-secondary">{isAr ? '— نسبة غير قابلة للاحتساب لأن قيمة الحجوزات صفر.' : '— Percentage not calculable because booking value is zero.'}</p>}
        </Card>
      )}
    </div>
  );
}

// ─── Cash Flow Tab ────────────────────────────────────────────────────────────

interface CfAdjustment { labelAr: string; labelEn: string; amount: number }
interface CfLine       { code: string; nameAr: string; nameEn: string; amount: number }

interface CashFlowData {
  period:   { from: string; to: string };
  operating: { netIncome: number; adjustments: CfAdjustment[]; total: number };
  investing: { lines: CfLine[]; total: number };
  financing: { lines: CfLine[]; total: number };
  netCashChange:     number;
  exchangeRateEffect: number;
  cashAndBankChange: number;
  difference: number;
  unclassified: CfLine[];
  mixedFinancingCount: number;
  isReconciled:      boolean;
}

function CashFlowTab({ isAr, fmtLocale, onOutputReady }: { isAr: boolean; fmtLocale: string; onOutputReady?: ReportReadyChange }) {
  const currentYear = Number(todayIsoDate().slice(0, 4));
  const [initial] = useState(() => readReportRange('cashflow', { from: `${currentYear}-01-01`, to: todayIsoDate() })!);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [data,    setData]    = useState<CashFlowData | null>(null);
  const [loading, setLoading] = useState(false);
  const [err,     setErr]     = useState('');

  const [query, setQuery] = useState({ from, to });
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr('');
    setData(null);
    apiFetch<CashFlowData>(`/api/reports/cash-flow?from=${query.from}&to=${query.to}`)
      .then(d => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setErr(isAr ? 'تعذّر تحميل البيانات' : 'Failed to load data'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [query, isAr]);

  const issue = reportRangeIssue(from, to);
  const displayed = !issue && data && data.period.from === from && data.period.to === to ? data : null;
  const ready = !!displayed && !loading && !err;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput('standard', isAr, `${from}/${to}`, ready);
  function exportFlow(d: CashFlowData) {
    const rows: (string | number)[][] = [
      [reportTitle('cashflow', isAr)],
      [isAr ? 'من' : 'From', d.period.from], [isAr ? 'إلى' : 'To', d.period.to],
      [isAr ? 'البند' : 'Item', isAr ? 'المبلغ (ر.س)' : 'SAR'],
      [isAr ? 'صافي الدخل' : 'Net income', d.operating.netIncome / 100],
      ...d.operating.adjustments.map(a => [isAr ? a.labelAr : a.labelEn, a.amount / 100]),
      [isAr ? 'صافي النقد من التشغيل' : 'Operating total', d.operating.total / 100],
      ...d.investing.lines.map(l => [isAr ? l.nameAr : l.nameEn, l.amount / 100]),
      [isAr ? 'صافي النقد من الاستثمار' : 'Investing total', d.investing.total / 100],
      ...d.financing.lines.map(l => [isAr ? l.nameAr : l.nameEn, l.amount / 100]),
      [isAr ? 'صافي النقد من التمويل' : 'Financing total', d.financing.total / 100],
      [isAr ? 'صافي التدفقات المصنفة' : 'Classified net change', d.netCashChange / 100],
      [isAr ? 'أثر تغير أسعار الصرف على النقدية' : 'Exchange rate effect on cash', d.exchangeRateEffect / 100],
      [isAr ? 'حركة الصندوق والبنك' : 'Cash and bank movement', d.cashAndBankChange / 100],
      [isAr ? 'الفرق' : 'Difference', d.difference / 100],
      [isAr ? 'عدد قيود الاستثمار والتمويل النقدية المختلطة التي تحتاج مراجعة' : 'Mixed investing and financing entries requiring review', d.mixedFinancingCount],
      ...d.unclassified.map(l => [(isAr ? 'غير مصنف ' : 'Unclassified ') + l.code, l.amount / 100]),
    ];
    downloadCSV(rows, reportFileName('cashflow', isAr, `${d.period.from}-${d.period.to}`));
  }

  function SectionHeader({ title, total, color }: { title: string; total: number; color: string }) {
    return (
      <div data-print-section-heading className={`flex items-center justify-between px-5 py-3 ${color} border-b`}>
        <h3 className="text-sm font-bold text-slate-700 uppercase tracking-wide">{title}</h3>
        <span className={`text-base font-black tabular-nums ${total >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
          {total < 0 ? '(' : ''}{formatCurrency(Math.abs(total), fmtLocale)}{total < 0 ? ')' : ''}
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Date range controls */}
      <Card padding="sm" className="print:hidden">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">{isAr ? 'من' : 'From'}</label>
            <input type="date" value={from} lang={isAr ? 'ar' : 'en'} dir="ltr" aria-label={isAr ? 'من' : 'From'} aria-invalid={!!issue} onChange={e => { onOutputReady?.(false); writeReportRange('cashflow', { from: e.target.value, to }); setFrom(e.target.value); }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">{isAr ? 'إلى' : 'To'}</label>
            <input type="date" value={to} lang={isAr ? 'ar' : 'en'} dir="ltr" aria-label={isAr ? 'إلى' : 'To'} aria-invalid={!!issue} onChange={e => { onOutputReady?.(false); writeReportRange('cashflow', { from, to: e.target.value }); setTo(e.target.value); }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
          </div>
          <button onClick={() => { onOutputReady?.(false); setData(null); setQuery({ from, to }); }} disabled={loading || !!issue}
            className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium hover:bg-brand-700 transition-colors disabled:opacity-50">
            {loading ? '...' : (isAr ? 'تحديث' : 'Refresh')}
          </button>
          <button onClick={() => displayed && exportFlow(displayed)} disabled={!ready}
            className="rounded-lg border px-4 py-2 text-sm disabled:opacity-50">{isAr ? 'تصدير CSV' : 'Export CSV'}</button>
        </div>
      </Card>

      <ReportRangeFeedback from={from} to={to} isAr={isAr} unapplied={from !== query.from || to !== query.to} />
      {ready && <FinancialReportHeader id="cashflow" isAr={isAr} period={{kind:"range",from,to}} />}
      {err && <Card><p className="text-red-600 text-sm py-4 text-center">{err}</p></Card>}
      {loading && <LoadingPane />}

      {!loading && data && displayed && (
        <div data-print-compact-report className="space-y-4">
          {/* Operating */}
          <Card padding="none" className="overflow-hidden">
            <SectionHeader
              title={isAr ? 'أ. التدفقات النقدية من الأنشطة التشغيلية' : 'A. Cash Flows from Operating Activities'}
              total={data.operating.total} color="bg-brand-50" />
            <div className="divide-y divide-slate-100">
              <div className="flex justify-between px-5 py-3 text-sm">
                <span className="text-slate-700 font-medium">{isAr ? 'صافي الدخل' : 'Net Income'}</span>
                <span className={`tabular-nums font-bold ${data.operating.netIncome >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                  {formatCurrency(data.operating.netIncome, fmtLocale)}
                </span>
              </div>
              {data.operating.adjustments.filter(a => a.amount !== 0).map((a, i) => (
                <div key={i} className="flex justify-between px-5 py-2.5 text-sm">
                  <span className="text-slate-600">{isAr ? a.labelAr : a.labelEn}</span>
                  <span className={`tabular-nums ${a.amount >= 0 ? 'text-slate-700' : 'text-red-500'}`}>
                    {a.amount >= 0 ? '+' : ''}{formatCurrency(a.amount, fmtLocale)}
                  </span>
                </div>
              ))}
            </div>
          </Card>

          {/* Investing */}
          <Card padding="none" className="overflow-hidden">
            <SectionHeader
              title={isAr ? 'ب. التدفقات النقدية من الأنشطة الاستثمارية' : 'B. Cash Flows from Investing Activities'}
              total={data.investing.total} color="bg-amber-50" />
            {data.investing.lines.length === 0
              ? <p className="px-5 py-4 text-sm text-slate-400">{isAr ? 'لا توجد حركات استثمارية' : 'No investing activity'}</p>
              : <div className="divide-y divide-slate-100">
                  {data.investing.lines.map((l, i) => (
                    <div key={i} className="flex justify-between px-5 py-2.5 text-sm">
                      <span className="text-slate-600">{isAr ? l.nameAr : l.nameEn} <span className="text-slate-400 text-xs">{l.code}</span></span>
                      <span className={`tabular-nums ${l.amount >= 0 ? 'text-slate-700' : 'text-red-500'}`}>
                        {l.amount >= 0 ? '+' : ''}{formatCurrency(l.amount, fmtLocale)}
                      </span>
                    </div>
                  ))}
                </div>}
          </Card>

          {/* Financing */}
          <Card padding="none" className="overflow-hidden">
            <SectionHeader
              title={isAr ? 'ج. التدفقات النقدية من الأنشطة التمويلية' : 'C. Cash Flows from Financing Activities'}
              total={data.financing.total} color="bg-purple-50" />
            {data.financing.lines.length === 0
              ? <p className="px-5 py-4 text-sm text-slate-400">{isAr ? 'لا توجد حركات تمويلية' : 'No financing activity'}</p>
              : <div className="divide-y divide-slate-100">
                  {data.financing.lines.map((l, i) => (
                    <div key={i} className="flex justify-between px-5 py-2.5 text-sm">
                      <span className="text-slate-600">{isAr ? l.nameAr : l.nameEn} <span className="text-slate-400 text-xs">{l.code}</span></span>
                      <span className={`tabular-nums ${l.amount >= 0 ? 'text-slate-700' : 'text-red-500'}`}>
                        {l.amount >= 0 ? '+' : ''}{formatCurrency(l.amount, fmtLocale)}
                      </span>
                    </div>
                  ))}
                </div>}
          </Card>

          {/* Net change */}
          <Card className={`border-2 ${data.isReconciled ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'}`}>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-slate-500 mb-0.5">
                  {isAr ? 'صافي التدفقات المصنفة' : 'Classified net change'}
                </p>
                {!data.isReconciled && <p role="alert" className="text-sm text-amber-800">{isAr ? 'تحتاج المطابقة إلى مراجعة — الفرق: ' : 'Reconciliation requires review — difference: '}<bdi>{formatCurrency(data.difference, fmtLocale)}</bdi></p>}
                <p className="text-xs mt-1">{isAr ? 'أثر تغير أسعار الصرف على النقدية: ' : 'Exchange rate effect on cash: '}<bdi>{formatCurrency(data.exchangeRateEffect, fmtLocale)}</bdi></p>
                <details data-print-appendix className="text-xs mt-2"><summary className="cursor-pointer rounded py-1 focus-visible:ring-2">{isAr ? 'تفاصيل المطابقة' : 'Reconciliation details'}</summary>
                  <p>{isAr ? 'حركة الصندوق والبنك: ' : 'Cash and bank movement: '}<bdi>{formatCurrency(data.cashAndBankChange, fmtLocale)}</bdi>{' · '}{isAr ? 'الفرق: ' : 'Difference: '}<bdi>{formatCurrency(data.difference, fmtLocale)}</bdi></p>
                </details>
                {data.mixedFinancingCount > 0 && <p role="alert" className="text-sm mt-1 text-amber-800">
                  {isAr ? 'راجع توزيع النقد بين الاستثمار والتمويل قبل اعتماد الإجماليات' : 'Verify the cash split between investing and financing before relying on the totals'}
                  {' · '}{data.mixedFinancingCount}
                </p>}
                {data.unclassified.map(line => <p key={line.code} className="text-xs mt-1 text-amber-700">
                  {isAr ? 'غير مصنف' : 'Unclassified'} {line.code} · {formatCurrency(line.amount, fmtLocale)}
                </p>)}
              </div>
              <p className={`text-2xl font-black tabular-nums ${data.netCashChange >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                {data.netCashChange < 0 ? '(' : ''}{formatCurrency(Math.abs(data.netCashChange), fmtLocale)}{data.netCashChange < 0 ? ')' : ''}
              </p>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

// ─── Supplier Aging Tab ───────────────────────────────────────────────────────

function SupplierAgingTab({ isAr, fmtLocale, onOutputReady }: { isAr: boolean; fmtLocale: string; onOutputReady?: ReportReadyChange }) {
  const today   = todayIsoDate();
  const [asOf, setAsOf] = useState(() => readReportAsOf('ap', today));
  const [rows,    setRows]    = useState<SupplierAgingRow[]>([]);
  const [totals,  setTotals]  = useState<AgingTotals | null>(null);
  const [reconciliation, setReconciliation] = useState<SupplierAgingReconciliation | null>(null);
  const [loading, setLoading] = useState(false);
  const [err,     setErr]     = useState('');

  const [loadedDate, setLoadedDate] = useState('');
  const serial = useRef(0);
  function load() {
    const ticket = ++serial.current; const date = asOf;
    if (!asOf) return;
    setLoading(true);
    setErr('');
    setRows([]);
    setTotals(null);
    setReconciliation(null);
    apiFetch<{ rows: SupplierAgingRow[]; totals: AgingTotals; reconciliation: SupplierAgingReconciliation; error?: string }>(`/api/reports/supplier-aging?asOf=${asOf}`)
      .then((d) => {
        if (ticket !== serial.current) return; setLoadedDate(date);
        if (d.error) throw new Error(d.error);
        setRows(d.rows ?? []);
        setTotals(d.totals ?? null);
        setReconciliation(d.reconciliation ?? null);
      })
      .catch((error: unknown) => { if (ticket === serial.current) setErr(error instanceof Error ? error.message : (isAr ? 'تعذّر تحميل البيانات' : 'Failed to load data')); })
      .finally(() => { if (ticket === serial.current) setLoading(false); });
  }

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = !loading && !err && !!totals && !!reconciliation && asOf === loadedDate;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput('standard', isAr, asOf, ready);
  function exportCsv() {
    if (!ready || !totals || !reconciliation) return;
    downloadCSV(supplierAgingCsvRows(loadedDate, rows, totals, reconciliation, isAr), reportFileName('ap', isAr, loadedDate));
  }
  const explained = reconciliation?.unexplainedDifference === 0;

  return (
    <div className="space-y-5">
      {ready && <FinancialReportHeader id="ap" isAr={isAr} period={{kind:"asOf",asOf:loadedDate}} />}
      <Card padding="sm" className="print:hidden">
        <div data-ap-controls className="grid min-w-0 grid-cols-2 items-end gap-3 sm:flex sm:flex-wrap">
          <div className="col-span-2 min-w-0 sm:w-44">
            <label className="text-xs font-medium text-slate-600 block mb-1">{isAr ? 'كما في تاريخ' : 'As of Date'}</label>
            <input type="date" lang={isAr ? 'ar' : 'en'} dir="ltr" value={asOf} max={today} onChange={e => { writeReportQuery({ apAsOf: e.target.value || null }); setAsOf(e.target.value); }}
              className="w-full min-w-0 rounded-lg border border-surface-border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
          </div>
          <button onClick={load} disabled={loading || !asOf}
            className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium hover:bg-brand-700 transition-colors disabled:opacity-50">
            {isAr ? 'تحديث' : 'Refresh'}
          </button>
          <button disabled={!ready} onClick={exportCsv} className="min-w-0 rounded-lg border p-2">{isAr ? 'تصدير CSV' : 'Export CSV'}</button>
        </div>
      </Card>

      {err    && <Card><p className="text-red-600 text-sm py-4 text-center">{err}</p></Card>}
      {loading && <LoadingPane />}

      {ready && reconciliation && (
        <ReconciliationDetails isAr={isAr} warning={!explained || !reconciliation.historicalSnapshotAvailable}
          summary={<>{isAr ? 'رصيد الأستاذ: ' : 'Ledger balance: '}<bdi>{formatCurrency(reconciliation.apGlBalance, fmtLocale)}</bdi>{' · '}
            {!reconciliation.historicalSnapshotAvailable ? (isAr ? 'المطابقة التاريخية غير متاحة' : 'Historical reconciliation unavailable') : <>{isAr ? 'فرق غير مفسر: ' : 'Unexplained difference: '}<bdi>{reconciliation.unexplainedDifference === null ? '—' : formatCurrency(reconciliation.unexplainedDifference, fmtLocale)}</bdi>{!explained && (isAr ? ' — يحتاج مراجعة' : ' — review required')}</>}</>}>
        <div className={`flex items-start gap-3 px-4 py-3 rounded-xl border text-sm ${explained ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-amber-50 border-amber-300 text-amber-800'}`}>
          {explained ? <CheckCircle2 size={18} className="mt-0.5 flex-shrink-0" /> : <AlertCircle size={18} className="mt-0.5 flex-shrink-0" />}
          <div>
            <p className="font-bold">
              {!reconciliation.historicalSnapshotAvailable
                ? (isAr ? 'المطابقة التاريخية غير متاحة' : 'Historical reconciliation unavailable')
                : explained
                ? reconciliation.difference === 0
                  ? (isAr ? 'تمت مطابقة الذمم الدائنة مع دفتر الأستاذ' : 'Trade AP reconciled to the general ledger')
                  : (isAr ? 'فرق المطابقة موضح بالمستندات أدناه' : 'The reconciliation difference is explained below')
                : (isAr ? 'يوجد فرق يحتاج مراجعة في ذمم الموردين' : 'Supplier payables require reconciliation review')}
            </p>
            <dl className="text-xs mt-2 grid grid-cols-[auto_auto] gap-x-5 gap-y-1">
              {supplierAgingReconciliationRows(reconciliation, isAr).map(([label, amount]) => (
                <Fragment key={label}>
                  <dt>{label}</dt>
                  <dd className="text-end tabular-nums">{amount === null ? '—' : formatCurrency(amount, fmtLocale)}</dd>
                </Fragment>
              ))}
            </dl>
            {!!reconciliation.unassignedCostDocuments?.length && <ul className="mt-3 space-y-1 text-xs">
              {reconciliation.unassignedCostDocuments.map(document => <li key={document.invoiceId}>
                <a className="underline" href={`/${isAr ? 'ar' : 'en'}/invoices/${encodeURIComponent(document.invoiceId)}`}>
                  <bdi>{document.number}</bdi>
                </a>{' · '}{formatCurrency(document.amountHalalas, fmtLocale)}
              </li>)}
            </ul>}
            {!reconciliation.historicalSnapshotAvailable && (
              <p className="text-xs mt-1 font-semibold">
                {isAr
                  ? `أعمار الذمم التفصيلية متاحة بتاريخ ${formatDate(reconciliation.balanceSnapshotDate, fmtLocale)}. يعرض هذا التاريخ رصيد دفتر الأستاذ فقط.`
                  : `Supplier aging detail is available as of ${formatDate(reconciliation.balanceSnapshotDate, fmtLocale)}. The selected date shows the general ledger balance only.`}
              </p>
            )}
          </div>
        </div>
        </ReconciliationDetails>
      )}

      {ready && reconciliation?.historicalSnapshotAvailable && rows.length === 0 && (
        <Card><p className="text-sm text-slate-400 text-center py-10">{isAr ? 'لا توجد ذمم دائنة مستحقة' : 'No outstanding AP balances'}</p></Card>
      )}

      {ready && reconciliation?.historicalSnapshotAvailable && totals && <dl data-ap-mobile-totals className="grid grid-cols-2 gap-3 text-sm sm:hidden print:hidden">
        <div className="min-w-0 rounded-xl border border-surface-border bg-surface-card p-3"><dt>{isAr ? 'إجمالي الذمم الدائنة' : 'Gross payable'}</dt><dd className="font-bold tabular-nums"><bdi>{formatCurrency(totals.total, fmtLocale)}</bdi></dd></div>
        <div className="min-w-0 rounded-xl border border-surface-border bg-surface-card p-3"><dt>{isAr ? 'غير موزع' : 'Unallocated'}</dt><dd className="font-bold tabular-nums"><bdi>{formatCurrency(totals.unallocated, fmtLocale)}</bdi></dd></div>
      </dl>}
      {ready && rows.length > 0 && <div className="print:hidden"><MobileList>{rows.map(row => <MobileListItem key={row.supplierId}>
        <p className="min-w-0 break-words font-semibold text-content-primary">{row.supplierName}</p>
        <p>{isAr ? 'إجمالي الذمم: ' : 'Gross payable: '}<bdi className="font-bold">{formatCurrency(row.total, fmtLocale)}</bdi></p>
        <details><summary className="cursor-pointer rounded py-2 focus-visible:ring-2">{isAr ? 'تفاصيل أعمار الذمم' : 'Aging details'}</summary>
          <dl className="grid grid-cols-2 gap-2 text-sm">{[[isAr ? 'حالي وحتى 30 يومًا' : 'Current to 30 days', row.current], ['31–60',row.days31_60], ['61–90',row.days61_90], ['90+',row.days91plus], [isAr ? 'غير موزع' : 'Unallocated',row.unallocated]].map(([label,amount]) => <div key={String(label)}><dt>{label}</dt><dd><bdi>{formatCurrency(Number(amount),fmtLocale)}</bdi></dd></div>)}</dl>
        </details>
      </MobileListItem>)}</MobileList></div>}
      {ready && rows.length > 0 && (
        <Card className="hidden sm:block print:block">
          <ReportTableRegion isAr={isAr} label={isAr ? 'تفاصيل أعمار الذمم الدائنة' : 'Accounts payable aging detail'}>
            <table className="w-full min-w-[640px] text-sm print:min-w-0">
              <thead>
                <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  <th className="py-3 pe-4 text-start">{isAr ? 'المورد' : 'Supplier'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'جاري (0-30)' : 'Current (0-30d)'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? '31-60 يوم' : '31-60 days'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? '61-90 يوم' : '61-90 days'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? '+90 يوم' : '90+ days'}</th>
                  <th className="py-3 px-3 text-end">{isAr ? 'غير موزع' : 'Unallocated'}</th>
                  <th className="py-3 ps-3 text-end">{isAr ? 'إجمالي الذمم' : 'Gross Payable'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {rows.map(r => (
                  <tr key={r.supplierId} className="hover:bg-surface-elevated transition-colors">
                    <td className="min-w-36 max-w-64 break-words py-3 pe-4 font-medium text-content-primary">{r.supplierName}</td>
                    <td className="py-3 px-3 text-end text-slate-700 tabular-nums">{r.current > 0 ? formatCurrency(r.current, fmtLocale) : '—'}</td>
                    <td className="py-3 px-3 text-end tabular-nums">{r.days31_60  > 0 ? <span className="text-amber-600 font-medium">{formatCurrency(r.days31_60,  fmtLocale)}</span> : '—'}</td>
                    <td className="py-3 px-3 text-end tabular-nums">{r.days61_90  > 0 ? <span className="text-orange-600 font-medium">{formatCurrency(r.days61_90,  fmtLocale)}</span> : '—'}</td>
                    <td className="py-3 px-3 text-end tabular-nums">{r.days91plus > 0 ? <span className="text-red-600 font-bold">{formatCurrency(r.days91plus, fmtLocale)}</span> : '—'}</td>
                    <td className="py-3 px-3 text-end tabular-nums">{r.unallocated > 0 ? <span className="text-purple-600 font-bold">{formatCurrency(r.unallocated, fmtLocale)}</span> : '—'}</td>
                    <td className="py-3 ps-3 text-end font-bold text-slate-900 tabular-nums">{formatCurrency(r.total, fmtLocale)}</td>
                  </tr>
                ))}
              </tbody>
              {totals && (
                <tfoot>
                  <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                    <td className="py-3 pe-4 text-slate-800">{isAr ? 'الإجمالي' : 'Total'}</td>
                    <td className="py-3 px-3 text-end text-slate-700 tabular-nums">{formatCurrency(totals.current,    fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-amber-600 tabular-nums">{formatCurrency(totals.days31_60,  fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-orange-600 tabular-nums">{formatCurrency(totals.days61_90,  fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-red-600 tabular-nums">{formatCurrency(totals.days91plus, fmtLocale)}</td>
                    <td className="py-3 px-3 text-end text-purple-600 tabular-nums">{formatCurrency(totals.unallocated, fmtLocale)}</td>
                    <td className="py-3 ps-3 text-end text-slate-900 tabular-nums">{formatCurrency(totals.total,      fmtLocale)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </ReportTableRegion>
        </Card>
      )}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

type TabId = ReportId;

export default function ReportsPage() {
  const isAr = useLocale() === 'ar';
  const [navigation, setNavigation] = useState(0);
  useEffect(() => { const sync = () => setNavigation(value => value + 1); window.addEventListener('popstate', sync); return () => window.removeEventListener('popstate', sync); }, []);
  const { user, loading } = useAuth();
  const { isLoading, canAccess, managerReportsAvailable, trialAvailable, reportSubject } = useSubscription();
  if (loading || isLoading) return <LoadingPane />;
  if (!user?.agencyId || !canAccess('reports') ||
      reportSubject !== JSON.stringify([user.uid, user.agencyId, user.claims.role])) {
    return <Card><p role="alert">{isAr
      ? 'التقارير المالية غير متاحة لهذا الحساب. راجع مسؤول الوكالة للتحقق من الصلاحيات.'
      : 'Financial reports are unavailable for this account. Ask your agency administrator to check access.'}</p></Card>;
  }
  const canUseAccounting = trialAvailable && canAccess('accounting');
  const canManage = managerReportsAvailable && ['owner', 'admin', 'manager'].includes(user.claims.role);
  return <ReportsContent key={JSON.stringify([user.uid, user.agencyId, canUseAccounting, canManage, navigation])}
    canUseAccounting={canUseAccounting} canManage={canManage} />;
}

function ReportsContent({ canUseAccounting, canManage }: { canUseAccounting: boolean; canManage: boolean }) {
  const locale    = useLocale();
  const isAr      = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';

  const { user } = useAuth();
  const agencyId = (user?.agencyId as string | undefined) ?? null;

  const { monthly, typeMix, loading: loadingReports, error: reportsError, period: reportsPeriod, year, setYear } = useReportsData(agencyId);
  const { accounts } = useChartOfAccounts(canUseAccounting);

  const [activeTab, setActive] = useState<TabId>(() => { const tab = readReportTab(); return tab === 'trial' && !canUseAccounting || ['booking-profit', 'supplier-profit'].includes(tab) && !canManage ? 'overview' : tab; });
  function setActiveTab(tab: TabId) { setActive(tab); setShowExport(false); writeReportQuery({ report: tab }, true); }
  useEffect(() => {
    const previousTitle = document.title;
    document.title = reportTitle(activeTab, isAr);
    return () => { document.title = previousTitle; };
  }, [activeTab, isAr]);
  const [vatRange, setVatRangeState] = useState<VatDateRange>(() => readReportRange('vat', { from: `${VAT_REPORT_YEAR}-01-01`, to: todayIsoDate() })!);
  function setVatRange(value: VatDateRange) { writeReportRange('vat', value); setVatRangeState(value); }
  const [showExport, setShowExport] = useState(false);
  const [outputState, setOutputState] = useState<{ tab: TabId; ready: boolean } | null>(null);
  const readyHandlers = useMemo(() => {
    const track = (tab: TabId) => (ready: boolean) => setOutputState(previous => previous?.tab === tab && previous.ready === ready ? previous : { tab, ready });
    return { trial: track('trial'), pl: track('pl'), cashflow: track('cashflow'), equity: track('equity'), vat: track('vat'), bs: track('bs'), ar: track('ar'), ap: track('ap'), 'booking-profit': track('booking-profit'), 'supplier-profit': track('supplier-profit') };
  }, []);
  const outputReady = ['trial', 'pl', 'cashflow', 'equity', 'vat', 'bs', 'ar', 'ap', 'booking-profit', 'supplier-profit'].includes(activeTab)
    ? outputState?.tab === activeTab && outputState.ready : !loadingReports && !reportsError;


  const scope = activeTab === 'trial' ? 'trial'
    : activeTab === 'booking-profit' || activeTab === 'supplier-profit' ? 'manager' : 'standard';
  const { run, printReport } = useReportOutput(scope, isAr,
    JSON.stringify([activeTab, year, vatRange.from, vatRange.to, outputReady]), outputReady);

  function handleExportCSV() {
    if (!outputReady) return;
    setShowExport(false);
    const stamp = todayIsoDate();

    void run(async signal => {
      if (activeTab === 'overview') {
        if (!reportsPeriod || reportsError) throw new Error('Report unavailable');
        return () => saveCSV(dashboardCsvRows(monthly, reportsPeriod, isAr), reportFileName('overview', isAr, String(year)));
      } else if (activeTab === 'vat') {
        const d = await apiFetch<VatReturnData>(`/api/reports/vat-return?from=${vatRange.from}&to=${vatRange.to}`, { signal, cache: 'no-store' });
        return () => saveCSV([
          [reportTitle(activeTab, isAr)],
          [isAr ? 'مسودة مراجعة من دفتر الأستاذ؛ لا تُرسل إلى الهيئة وتحتاج اعتماد المحاسب.' : 'Draft — review and accountant approval before filing; not submitted to the authority and requires accountant approval.'],
          [isAr ? 'من تاريخ' : 'From', d.period.from, isAr ? 'إلى تاريخ' : 'To', d.period.to],
          isAr ? ['البند', 'الوعاء الضريبي (ر.س)', 'الضريبة (ر.س)'] : ['Item', 'Tax base (SAR)', 'VAT (SAR)'],
          [isAr ? 'إمدادات بالنسبة الأساسية' : 'Standard-rated supplies', d.summary.standardRatedSales / 100, d.summary.outputVat / 100],
          [isAr ? 'إمدادات صفرية' : 'Zero-rated supplies', d.summary.zeroRatedSales / 100, 0],
          [isAr ? 'إمدادات معفاة' : 'Exempt supplies', d.summary.exemptSales / 100, 0],
          [isAr ? 'خارج النطاق' : 'Out of scope', d.summary.outOfScopeSales / 100, 0],
          [(isAr ? 'تحتاج مراجعة التصنيف (' : 'Classification review (') + d.summary.unclassifiedCount + ')', d.summary.unclassifiedSales / 100, ''],
          [isAr ? 'ضريبة المدخلات' : 'Input VAT', '', d.summary.inputVat / 100],
          [(isAr ? 'سندات بلا قيد مرحّل مطابق (' : 'Unmatched vouchers (') + d.purchases.unmatchedCount + ')', '', ''],
          [isAr ? 'فرق ضريبة المدخلات عن قيود الصرف' : 'Input VAT difference from vouchers', '', d.purchases.inputVatDifference / 100],
          [isAr ? 'صافي ضريبة القيمة المضافة المستحقة' : 'Net VAT due', 0, d.summary.netVatPayable / 100],
          [isAr ? 'فرق المطابقة مع الفواتير' : 'Invoice reconciliation difference', 0, d.reconciliation.difference / 100],
        ], reportFileName('vat', isAr, `${vatRange.from}-${vatRange.to}`));
      } else if (activeTab === 'profit') {
        if (!reportsPeriod || reportsError) throw new Error('Report unavailable');
        return () => saveCSV([
          [reportTitle(activeTab, isAr)],
          ...dashboardCsvRows(monthly, reportsPeriod, isAr),
          [],
          [isAr ? 'الخدمة' : 'Service', isAr ? 'عدد الحجوزات' : 'Bookings', isAr ? 'النسبة %' : 'Percent %'],
          ...typeMix.map(t => [isAr ? t.nameAr : t.nameEn, t.count, t.pct]),
        ], reportFileName('profit', isAr, String(year)));
      }
      throw new Error('Report unavailable');
    });
  }

  const tabs: { id: TabId; icon: ReactNode; }[] = [
    { id: 'overview', icon: <BarChart3  size={16} /> },
    { id: 'trial',    icon: <Scale      size={16} /> },
    { id: 'pl',       icon: <ListTree   size={16} /> },
    { id: 'ar',       icon: <Receipt    size={16} /> },
    { id: 'equity', icon: <Building2 size={16} /> },
    { id: 'bs',       icon: <Building2  size={16} /> },
    { id: 'profit',          icon: <PieChart   size={16} /> },
    { id: 'booking-profit',  icon: <TrendingUp size={16} /> },
    { id: 'supplier-profit', icon: <Building2  size={16} /> },
    { id: 'ap',              icon: <Receipt    size={16} /> },
    { id: 'cashflow',        icon: <Wallet     size={16} /> },
    { id: 'vat',             icon: <Stamp      size={16} /> },
  ];
  const visibleTabs = tabs.filter(tab => tab.id === 'trial' ? canUseAccounting : tab.id === 'booking-profit' || tab.id === 'supplier-profit' ? canManage : true);

  return (
    <div data-report-output className="space-y-6">
      {/* Page header */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 print:hidden">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-slate-900">{isAr ? 'التقارير' : 'Reports'}</h1>
          <p className="text-slate-500 text-sm mt-0.5">
            {isAr
              ? 'قوائم مالية وتقارير مساندة ومسودة إقرار ضريبة القيمة المضافة'
              : 'Financial statements, supporting reports and a draft VAT return'}
          </p>
          <Link href={`/${locale}/reports/financial-statements`} className="text-sm font-medium text-brand-700 underline underline-offset-2">
            {isAr ? 'مسودة حزمة القوائم المالية' : 'Draft financial statements'}
          </Link>
        </div>
        {!['pl', 'equity'].includes(activeTab) && <div className="flex flex-wrap items-center gap-2 relative">
          {activeTab !== 'trial' && <button onClick={() => printReport()} disabled={!outputReady}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50 transition-colors bg-white font-medium">
            <Printer size={14} />{isAr ? 'طباعة' : 'Print'}</button>}
          {['ar', 'ap', 'cashflow'].includes(activeTab) && <button type="button" onClick={() => printReport({ includeAppendix: true })} disabled={!outputReady} className="rounded-lg border border-surface-border px-3 py-2 text-sm text-content-primary">{isAr ? 'طباعة ملحق المطابقة' : 'Print reconciliation appendix'}</button>}
          {activeTab === 'trial' && <button type="button" disabled={!outputReady} onClick={() => printReport({ landscape: true })} className="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-sm text-content-primary"><Printer size={14}/>{isAr ? 'طباعة' : 'Print'}</button>}
          {activeTab === 'trial' && <MetricInfo isAr={isAr} label={isAr ? 'مساعدة حفظ PDF والطابعة' : 'PDF and printer help'}><p>{isAr ? 'لحفظ الملف، اختر «حفظ PDF» وحدد A4 أو Letter. للطباعة على الورق، استخدم «طباعة» واختر طابعتك.' : 'To save a file, choose Save PDF and select A4 or Letter. To print on paper, use Print and select your printer.'}</p></MetricInfo>}
          {['overview', 'profit', 'vat'].includes(activeTab) && <div className="relative">
            <button disabled={!outputReady} onClick={() => setShowExport(v => !v)}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50 transition-colors bg-white font-medium">
              <Download size={14} />
              {isAr ? 'تصدير' : 'Export'}
              <ChevronDown size={13} className={cn('transition-transform', showExport && 'rotate-180')} />
            </button>
            {showExport && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setShowExport(false)} />
                <div className="absolute end-0 top-full mt-1 w-56 bg-white border border-slate-200 rounded-xl shadow-lg z-20 py-1 overflow-hidden">
                  <div className="px-3 py-2 bg-slate-50 border-b border-slate-100">
                    <p className="text-xs font-bold text-slate-500 uppercase tracking-wide">
                      {isAr ? 'تصدير التقرير الحالي' : 'Export Current Report'}
                    </p>
                    <p className="text-xs text-brand-600 font-semibold mt-0.5">
                      {reportTitle(activeTab, isAr)}
                    </p>
                  </div>
                  {!['trial', 'pl', 'ar', 'bs', 'cashflow', 'equity', 'ap', 'booking-profit', 'supplier-profit'].includes(activeTab) && <button onClick={handleExportCSV}
                    disabled={!outputReady}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                    <Download size={14} className="text-emerald-600" />
                    {isAr ? 'تصدير CSV' : 'Export CSV'}
                  </button>}
                  <button disabled={!outputReady} onClick={() => { printReport(); setShowExport(false); }}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm text-slate-700 hover:bg-slate-50 transition-colors">
                    <FileText size={14} className="text-red-500" />
                    {isAr ? 'تصدير PDF (طباعة)' : 'Export PDF (Print)'}
                  </button>
                </div>
              </>
            )}
          </div>}
        </div>}
      </div>

      <ReportTabs items={visibleTabs} active={activeTab} onChange={setActiveTab} isAr={isAr} />
      <section id="report-panel" role="tabpanel" aria-label={reportTitle(activeTab, isAr)}>
        {activeTab === 'overview' && (
          <OverviewTab monthly={monthly} typeMix={typeMix} loading={loadingReports}
            error={reportsError} period={reportsPeriod} year={year} setYear={setYear} isAr={isAr} fmtLocale={fmtLocale} />
        )}
        {activeTab === 'trial' && (
          <TrialBalanceTab key={agencyId} locale={locale} onOutputReady={readyHandlers.trial} />
        )}
        {activeTab === 'pl' && (
          <IncomeStatementTab accounts={accounts} isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers.pl} />
        )}
        {activeTab === 'ar' && (
          <ArAgingTab onOutputReady={readyHandlers.ar} />
        )}
        {activeTab === 'equity' && <EquityMovementTab key={agencyId} isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers.equity} />}
        {activeTab === 'bs' && (
          <BalanceSheetTab key={agencyId} isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers.bs} />
        )}
        {activeTab === 'profit' && (
          <ProfitabilityTab monthly={monthly} typeMix={typeMix} loading={loadingReports} error={reportsError} period={reportsPeriod} isAr={isAr} fmtLocale={fmtLocale} />
        )}
        {activeTab === 'booking-profit' && (
          <BookingProfitabilityTab isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers['booking-profit']} />
        )}
        {activeTab === 'supplier-profit' && (
          <SupplierProfitabilityTab isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers['supplier-profit']} />
        )}
        {activeTab === 'ap' && (
          <SupplierAgingTab isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers.ap} />
        )}
        {activeTab === 'cashflow' && (
          <CashFlowTab key={agencyId} isAr={isAr} fmtLocale={fmtLocale} onOutputReady={readyHandlers.cashflow} />
        )}
        {activeTab === 'vat' && (
          <VATReturnTab key={agencyId} isAr={isAr} fmtLocale={fmtLocale} vatRange={vatRange} onVatRangeChange={setVatRange} onOutputReady={readyHandlers.vat} />
        )}
      </section>
    </div>
  );
}
