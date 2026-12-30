'use client';

import { MetricInfo } from '@/components/ui/ReportDisclosure';
import { readReportRange, writeReportRange, readReportDepth, writeReportQuery } from '@/lib/report-location';
import { todayIsoDate } from '@/lib/report-dates';

import { Fragment, useState, useEffect, useMemo } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Card } from '@/components/ui/Card';
import { formatCurrency, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { totalTrialBalanceRows } from '@/lib/trial-balance-totals';
import { reportRangeIssue } from '@/lib/report-dates';
import { ReportRangeFeedback } from '@/components/reports/ReportRangeFeedback';
import { useReportReadiness, type ReportReadyChange } from '@/hooks/useReportReadiness';
import { reportTitle, reportFileName } from '@/lib/report-catalog';
import { useReportOutput } from '@/hooks/useReportOutput';
import { CheckCircle2, AlertCircle, ChevronDown, ChevronRight, Download, Loader2 } from 'lucide-react';
import {
  rollupTrialBalance,
  type CoaHierarchyAccount,
  type CoaReportDepth,
  type TrialBalanceAmounts,
} from '@/lib/coa-hierarchy';

// ─── Types ────────────────────────────────────────────────────────────────────

interface TbRow {
  code:          string;
  nameAr:        string;
  nameEn:        string | null;
  type:          'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  level:         number;
  openDebit:     number;
  openCredit:    number;
  periodDebit:   number;
  periodCredit:  number;
  totalDebit:    number;
  totalCredit:   number;
  balance:       number;
  isDebitNormal: boolean;
}

interface TbResponse {
  asOf:             string;
  from:             string | null;
  rows:             TbRow[];
  accounts:         CoaHierarchyAccount[];
  grandTotalDebit:  number;
  grandTotalCredit: number;
  grandPeriodDebit: number;
  grandPeriodCredit: number;
  isBalanced:       boolean;
  error?:           string;
}

// ─── Category metadata ────────────────────────────────────────────────────────

const CATEGORY_META: Record<TbRow['type'], { labelAr: string; labelEn: string; bgColor: string; textColor: string }> = {
  asset:     { labelAr: 'الأصول',        labelEn: 'Assets',      bgColor: 'bg-blue-50/70',    textColor: 'text-blue-800'   },
  liability: { labelAr: 'الالتزامات',    labelEn: 'Liabilities', bgColor: 'bg-red-50/70',     textColor: 'text-red-800'    },
  equity:    { labelAr: 'حقوق الملكية',  labelEn: 'Equity',      bgColor: 'bg-purple-50/70',  textColor: 'text-purple-800' },
  revenue:   { labelAr: 'الإيرادات',     labelEn: 'Revenue',     bgColor: 'bg-emerald-50/70', textColor: 'text-emerald-800'},
  expense:   { labelAr: 'المصاريف',      labelEn: 'Expenses',    bgColor: 'bg-amber-50/70',   textColor: 'text-amber-800'  },
};

const CATEGORIES: TbRow['type'][] = ['asset', 'liability', 'equity', 'revenue', 'expense'];

// ─── Component ────────────────────────────────────────────────────────────────

export function TrialBalanceTab({ locale, standalone = false, onOutputReady }: { locale: string; standalone?: boolean; onOutputReady?: ReportReadyChange }) {
  const isAr      = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';

  const today = todayIsoDate();
  const [initial] = useState(() => readReportRange('trial', { from: '', to: today }, true)!);
  const [asOf, setAsOf] = useState(initial.to);
  const [from, setFrom] = useState(initial.from);
  const [result, setData] = useState<TbResponse | null>(null);
  const [refresh, setRefresh] = useState(0);
  const data = result?.asOf === asOf && (result.from ?? '') === from ? result : null;
  const [loading, setLoading] = useState(false);
  const [err,     setErr]     = useState('');
  const issue = reportRangeIssue(from, asOf, true);
  const ready = !issue && !!data && !loading && !err;
  useReportReadiness(ready, onOutputReady);
  const { downloadCSV } = useReportOutput(standalone ? 'ledger' : 'trial', isAr, asOf + '/' + from, ready);
  const [reportDepth, setDepth] = useState<CoaReportDepth>(() => readReportDepth('trial'));
  function setReportDepth(value: CoaReportDepth) { setDepth(value); writeReportQuery({ trialDepth: String(value) }); }
  const [expanded, setExpanded] = useState<Set<TbRow['type']>>(
    new Set<TbRow['type']>(CATEGORIES)
  );

  const toggleCat = (c: TbRow['type']) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(c) ? next.delete(c) : next.add(c);
    return next;
  });

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setErr('');
    if (reportRangeIssue(from, asOf, true)) { setLoading(false); return; }
    setLoading(true);
    const params = new URLSearchParams({ asOf });
    if (from) params.set('from', from);
    apiFetch<TbResponse>(`/api/accounting/trial-balance?${params}`)
      .then((d: TbResponse) => {
        if (cancelled) return;
        if (d.error) { setErr(d.error); return; }
        setData(d);
      })
      .catch((e: unknown) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : (isAr ? 'تعذّر تحميل البيانات' : 'Failed to load data'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [asOf, from, isAr, refresh]);

  const { directRows, rows } = useMemo(() => {
    const directRows = data?.rows ?? [];
    const listed = data?.accounts ?? [];
    const known = new Set(listed.map(account => account.code));
    const hierarchyAccounts = [
      ...listed,
      ...directRows.filter(row => !known.has(row.code)).map(row => ({
        id: `unmapped-${row.code}`,
        code: row.code,
        nameAr: row.nameAr,
        nameEn: row.nameEn,
        type: row.type,
        parentId: null,
        level: 1,
        allowDirectEntry: true,
        isActive: true,
      } satisfies CoaHierarchyAccount)),
    ];
    const directByCode = new Map<string, TrialBalanceAmounts>(directRows.map(row => [row.code, {
      openDebit: row.openDebit,
      openCredit: row.openCredit,
      periodDebit: row.periodDebit,
      periodCredit: row.periodCredit,
      totalDebit: row.totalDebit,
      totalCredit: row.totalCredit,
    }]));
    const rows = rollupTrialBalance(hierarchyAccounts, directByCode, reportDepth);
    return { directRows, rows };
  }, [data, reportDepth]);
  const grandTotalDebit = data?.grandTotalDebit  ?? 0;
  const grandTotalCredit= data?.grandTotalCredit ?? 0;
  const isBalanced      = data?.isBalanced       ?? true;
  const balanceTotals = useMemo(() => totalTrialBalanceRows(directRows), [directRows]);
  const periodDebitLabel = isAr ? 'إجمالي حركة المدين للفترة' : 'Gross Period Debit';
  const periodCreditLabel = isAr ? 'إجمالي حركة الدائن للفترة' : 'Gross Period Credit';
  const netDebitLabel = isAr ? 'صافي الرصيد المدين' : 'Net Closing Debit';
  const netCreditLabel = isAr ? 'صافي الرصيد الدائن' : 'Net Closing Credit';

  function handleExport(activity: boolean) {
    if (!ready || !data) return;
    const accountColumns = isAr ? ['الكود', 'الحساب', 'المستوى', 'نوع السطر'] : ['Code', 'Account', 'Level', 'Row Type'];
    const amountColumns = activity
      ? [periodDebitLabel, periodCreditLabel, netDebitLabel, netCreditLabel]
      : isAr ? ['إجمالي مدين', 'إجمالي دائن', 'رصيد مدين', 'رصيد دائن'] : ['Total Debit', 'Total Credit', 'Debit Balance', 'Credit Balance'];
    downloadCSV([
      [reportTitle('trial', isAr)],
      [isAr ? 'كما في تاريخ' : 'As of date', data.asOf],
      ...(data.from ? [[isAr ? 'من تاريخ' : 'From', data.from]] : []),
      [isAr ? 'مستوى عرض الحسابات' : 'Account display depth', reportDepth === 'all' ? (isAr ? 'الكل' : 'All') : reportDepth],
      [isAr ? 'العملة' : 'Currency', 'SAR'],
      [...accountColumns, ...amountColumns],
      ...rows.map(row => [
        row.code,
        isAr ? row.nameAr : (row.nameEn || row.nameAr),
        row.level,
        row.isSummary ? (isAr ? 'تجميعي' : 'Summary') : (isAr ? 'ترحيلي' : 'Posting'),
        (activity ? row.periodDebit : row.totalDebit) / 100,
        (activity ? row.periodCredit : row.totalCredit) / 100,
        Math.max(0, row.totalDebit - row.totalCredit) / 100,
        Math.max(0, row.totalCredit - row.totalDebit) / 100,
      ]),
      ['', isAr ? 'الإجمالي الكلي' : 'Grand Total', '', '',
        (activity ? data.grandPeriodDebit : grandTotalDebit) / 100,
        (activity ? data.grandPeriodCredit : grandTotalCredit) / 100,
        balanceTotals.balanceDebit / 100,
        balanceTotals.balanceCredit / 100,
      ],
    ], reportFileName('trial', isAr, `${activity ? (isAr ? 'حركة-الفترة-' : 'period-activity-') : ''}${data.from ? data.from + '-' : ''}${data.asOf}`));
  }

  return (
    <div data-trial-output className="space-y-5">
      <h2 data-print-redundant className="text-lg font-bold text-content-primary">{reportTitle('trial', isAr)}</h2>
      {/* ── Date controls ─────────────────────────────────────────────────── */}
      <Card padding="sm" className="print:hidden">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">
              {isAr ? 'كما في تاريخ' : 'As of Date'}
            </label>
            <input
              type="date" value={asOf}
              aria-label={isAr ? 'كما في تاريخ' : 'As of date'} lang={locale} dir="ltr" aria-invalid={!!issue}
              onChange={e => { onOutputReady?.(false); writeReportRange('trial', { from, to: e.target.value }, true); setAsOf(e.target.value); }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">
              {isAr ? 'من تاريخ (اختياري)' : 'From Date (optional)'}
            </label>
            <input
              type="date" value={from}
              aria-label={isAr ? 'من تاريخ (اختياري)' : 'From date (optional)'} lang={locale} dir="ltr" aria-invalid={!!issue}
              onChange={e => { onOutputReady?.(false); writeReportRange('trial', { from: e.target.value, to: asOf }, true); setFrom(e.target.value); }}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          <button
            onClick={() => { onOutputReady?.(false); setData(null); setRefresh(n => n + 1); }} disabled={loading || !!issue}
            className="px-4 py-2 rounded-lg bg-brand-600 text-white text-sm font-medium hover:bg-brand-700 transition-colors disabled:opacity-50 flex items-center gap-2"
          >
            {loading ? <Loader2 size={14} className="animate-spin" /> : null}
            {isAr ? 'تحديث' : 'Refresh'}
          </button>
          <div>
            <label className="text-xs font-medium text-slate-600 block mb-1">
              {isAr ? 'مستوى العرض' : 'Display depth'}
            </label>
            <select
              value={reportDepth}
              onChange={event => setReportDepth(event.target.value === 'all' ? 'all' : Number(event.target.value) as 3 | 4)}
              className="rounded-lg border border-slate-200 px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-brand-500"
            >
              <option value="3">{isAr ? 'حتى المستوى 3 — عرض القوائم' : 'Through level 3 — statements'}</option>
              <option value="4">{isAr ? 'حتى المستوى 4 — إداري' : 'Through level 4 — management'}</option>
              <option value="all">{isAr ? 'كل المستويات — تفصيلي' : 'All levels — detailed'}</option>
            </select>
          </div>
          <button
            onClick={() => handleExport(false)}
            disabled={!ready}
            className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 inline-flex items-center gap-2"
          >
            <Download size={14} />
            {isAr ? 'تصدير CSV' : 'Export CSV'}
          </button>
          <button
            onClick={() => handleExport(true)}
            disabled={!ready}
            className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 inline-flex items-center gap-2"
          >
            <Download size={14} />
            {isAr ? 'تصدير حركة الفترة CSV' : 'Export Period Activity CSV'}
          </button>
          {data?.asOf && (
            <p className="text-xs text-slate-400 self-end pb-2">
              {isAr ? `كما في: ${formatDate(data.asOf, fmtLocale)}` : `As of: ${formatDate(data.asOf, fmtLocale)}`}
              {data.from ? (isAr ? ` — من: ${formatDate(data.from, fmtLocale)}` : ` — from: ${formatDate(data.from, fmtLocale)}`) : ''}
            </p>
          )}
        </div>
      </Card>

      <ReportRangeFeedback from={from} to={asOf} optionalFrom isAr={isAr} />
      {err && (
        <div className="flex items-center gap-3 px-4 py-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
          <AlertCircle size={16} /> {err}
        </div>
      )}

      {loading && !data && (
        <div className="flex items-center justify-center py-20 text-slate-400 gap-2 text-sm">
          <Loader2 size={18} className="animate-spin" />
          {isAr ? 'جارٍ التحميل...' : 'Loading...'}
        </div>
      )}

      {/* ── Balance status ─────────────────────────────────────────────────── */}
      {data && (
        <div className={cn(
          'flex items-center gap-3 px-4 py-3 rounded-xl border text-sm font-semibold',
          isBalanced && 'print:hidden',
          isBalanced
            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
            : 'bg-red-50 border-red-200 text-red-800',
        )}>
          {isBalanced ? <CheckCircle2 size={16} className="flex-shrink-0" /> : <AlertCircle size={16} className="flex-shrink-0" />}
          {isBalanced
            ? (isAr ? 'الميزان متوازن — المدين يساوي الدائن' : 'Trial Balance is Balanced — Debit = Credit')
            : (isAr
                ? `تحذير: الميزان غير متوازن — الفرق: ${formatCurrency(Math.abs(grandTotalDebit - grandTotalCredit), fmtLocale)}`
                : `Warning: Unbalanced — Difference: ${formatCurrency(Math.abs(grandTotalDebit - grandTotalCredit), fmtLocale)}`)}
        </div>
      )}

      {/* ── Table ─────────────────────────────────────────────────────────── */}
      {data && (
        <Card padding="none">
          <MetricInfo isAr={isAr}><p className="px-5 py-3 text-xs text-slate-600">
            {isAr
              ? 'تشمل حركة الفترة القيود المرحّلة والقيود العكسية. ويشمل صافي الرصيد الرصيد الافتتاحي.'
              : 'Period activity includes all posted entries, including reversals. Net closing balances include opening balances.'}
          </p></MetricInfo>
          <p className="mb-2 text-sm text-content-secondary sm:hidden print:hidden">
            {isAr ? 'مرّر الجدول أفقيًا لعرض بقية أعمدة الميزان.' : 'Scroll the table horizontally to see the remaining columns.'}
          </p>
          <div className="overflow-x-auto" tabIndex={0} role="region"
            aria-label={isAr ? 'جدول ميزان المراجعة' : 'Trial balance table'}>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  <th className="text-start ps-5 pe-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider w-24">
                    {isAr ? 'الكود' : 'Code'}
                  </th>
                  <th className="text-start px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                    {isAr ? 'اسم الحساب' : 'Account Name'}
                  </th>
                  <th className="text-end px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                    {periodDebitLabel}
                  </th>
                  <th className="text-end px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                    {periodCreditLabel}
                  </th>
                  <th className="text-end px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                    {netDebitLabel}
                  </th>
                  <th className="text-end pe-5 px-3 py-3 text-xs font-bold text-slate-500 uppercase tracking-wider">
                    {netCreditLabel}
                  </th>
                </tr>
              </thead>

              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-16 text-center text-sm text-slate-400">
                      {isAr
                        ? 'لا توجد حركات في هذه الفترة'
                        : 'No movements in this period'}
                    </td>
                  </tr>
                ) : (
                  CATEGORIES.map(cat => {
                    const meta      = CATEGORY_META[cat];
                    const catRows   = rows.filter(r => r.type === cat);
                    if (catRows.length === 0) return null;

                    const directCatRows = directRows.filter(r => r.type === cat);
                    const catTotD = directCatRows.reduce((s, r) => s + r.periodDebit, 0);
                    const catTotC = directCatRows.reduce((s, r) => s + r.periodCredit, 0);
                    const catBalD = directCatRows.reduce((s, r) => s + Math.max(0, r.totalDebit - r.totalCredit), 0);
                    const catBalC = directCatRows.reduce((s, r) => s + Math.max(0, r.totalCredit - r.totalDebit), 0);
                    const isOpen  = expanded.has(cat);

                    return (
                      <Fragment key={cat}>
                        {/* Category header row */}
                        <tr
                          className={cn('cursor-pointer hover:brightness-95 transition-all', meta.bgColor)}
                          onClick={() => toggleCat(cat)}
                        >
                          <td colSpan={2} className="ps-4 pe-3 py-2.5">
                            <div className="flex items-center gap-2">
                              <span className="print:hidden text-slate-400">{isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
                              <span className={cn('text-sm font-bold', meta.textColor)}>
                                {isAr ? meta.labelAr : meta.labelEn}
                              </span>
                              <span className="print:hidden text-xs text-slate-400 font-normal">({catRows.length})</span>
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-end text-sm font-semibold tabular-nums font-mono text-slate-700">{catTotD > 0 ? formatCurrency(catTotD, fmtLocale) : '—'}</td>
                          <td className="px-3 py-2.5 text-end text-sm font-semibold tabular-nums font-mono text-slate-700">{catTotC > 0 ? formatCurrency(catTotC, fmtLocale) : '—'}</td>
                          <td className="px-3 py-2.5 text-end text-sm font-bold tabular-nums font-mono text-slate-900">{catBalD > 0 ? formatCurrency(catBalD, fmtLocale) : '—'}</td>
                          <td className="pe-5 px-3 py-2.5 text-end text-sm font-bold tabular-nums font-mono text-slate-900">{catBalC > 0 ? formatCurrency(catBalC, fmtLocale) : '—'}</td>
                        </tr>

                        {/* Account rows */}
                        {isOpen && catRows.map(r => {
                          const balDr = Math.max(0, r.totalDebit - r.totalCredit);
                          const balCr = Math.max(0, r.totalCredit - r.totalDebit);
                          return (
                            <tr key={r.code} className={cn('border-b border-slate-50 hover:bg-slate-50/40 transition-colors', r.isSummary && 'bg-slate-50/60 font-semibold')}>
                              <td className="ps-5 pe-3 py-2.5">
                                <span className="font-mono text-xs text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">{r.code}</span>
                              </td>
                              <td className="pe-3 py-2.5 text-slate-700" style={{ paddingInlineStart: `${24 + Math.max(0, r.level - 1) * 16}px` }}>
                                {isAr ? r.nameAr : (r.nameEn || r.nameAr)}
                                <span className="print:hidden ms-2 text-[10px] font-normal text-slate-400">{isAr ? `م${r.level}` : `L${r.level}`}</span>
                              </td>
                              <td className="px-3 py-2.5 text-end text-xs font-mono tabular-nums text-slate-600">{r.periodDebit > 0 ? formatCurrency(r.periodDebit, fmtLocale) : <span className="text-slate-300">—</span>}</td>
                              <td className="px-3 py-2.5 text-end text-xs font-mono tabular-nums text-slate-600">{r.periodCredit > 0 ? formatCurrency(r.periodCredit, fmtLocale) : <span className="text-slate-300">—</span>}</td>
                              <td className="px-3 py-2.5 text-end text-sm font-mono tabular-nums font-semibold text-slate-900">{balDr > 0 ? formatCurrency(balDr, fmtLocale) : <span className="text-slate-300">—</span>}</td>
                              <td className="pe-5 px-3 py-2.5 text-end text-sm font-mono tabular-nums font-semibold text-slate-900">{balCr > 0 ? formatCurrency(balCr, fmtLocale) : <span className="text-slate-300">—</span>}</td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    );
                  })
                )}
              </tbody>

              <tfoot>
                <tr className="bg-slate-100 border-t-2 border-slate-300">
                  <td colSpan={2} className="ps-5 pe-3 py-3.5">
                    <span className="text-sm font-black text-slate-900 uppercase tracking-wide">
                      {isAr ? 'الإجمالي الكلي' : 'Grand Total'}
                    </span>
                  </td>
                  <td className="px-3 py-3.5 text-end text-sm font-black tabular-nums font-mono text-slate-900">{formatCurrency(data.grandPeriodDebit, fmtLocale)}</td>
                  <td className="px-3 py-3.5 text-end text-sm font-black tabular-nums font-mono text-slate-900">{formatCurrency(data.grandPeriodCredit, fmtLocale)}</td>
                  <td className={cn('px-3 py-3.5 text-end text-sm font-black tabular-nums font-mono', isBalanced ? 'text-brand-700' : 'text-red-600')}>{formatCurrency(balanceTotals.balanceDebit, fmtLocale)}</td>
                  <td className={cn('pe-5 px-3 py-3.5 text-end text-sm font-black tabular-nums font-mono', isBalanced ? 'text-brand-700' : 'text-red-600')}>{formatCurrency(balanceTotals.balanceCredit, fmtLocale)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
