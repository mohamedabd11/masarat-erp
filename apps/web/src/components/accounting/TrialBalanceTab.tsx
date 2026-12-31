'use client';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { reportAgencyName, reportHeading } from '@/lib/report-heading';
import type { PdfPaper, TrialPdfModel } from '@/lib/trial-balance-pdf';
import { FinancialReportHeader } from '@/components/reports/FinancialReportHeader';

import { ReportTableRegion } from '@/components/ui/ReportTableRegion';
import { MetricInfo } from '@/components/ui/ReportDisclosure';
import { readReportRange, writeReportRange, readReportDepth, writeReportQuery } from '@/lib/report-location';
import { todayIsoDate } from '@/lib/report-dates';

import { Fragment, useState, useEffect, useMemo, type CSSProperties } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Card } from '@/components/ui/Card';
import { formatCurrency } from '@/lib/utils';
import { cn } from '@/lib/utils';
import { trialBalanceColumns, sumDirectTrialBalanceColumns, TRIAL_BALANCE_COLUMNS } from '@/lib/trial-balance-totals';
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
  const [initial] = useState(() => readReportRange('trial', { from: `${today.slice(0,4)}-01-01`, to: today }, true)!);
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
  const [reportDepth, setDepth] = useState<CoaReportDepth>(() => readReportDepth('trial'));
  const { downloadCSV,run:runOutput } = useReportOutput(standalone ? 'ledger' : 'trial', isAr, JSON.stringify([asOf,from,reportDepth,locale]), ready);
  const { reportAgencyNames } = useSubscription();
  const agencyName = reportAgencyName(reportAgencyNames, isAr);
  const [pdfPaper,setPdfPaper]=useState<PdfPaper>('a4');
  const [pdfBusy,setPdfBusy]=useState(false);
  const [pdfError,setPdfError]=useState('');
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
  const balanceWarning = isBalanced ? undefined : (isAr
    ? `تحذير: الميزان غير متوازن — الفرق: ${formatCurrency(Math.abs(grandTotalDebit - grandTotalCredit), fmtLocale)}`
    : `Warning: Unbalanced — Difference: ${formatCurrency(Math.abs(grandTotalDebit - grandTotalCredit), fmtLocale)}`);
  const columnTotals = useMemo(() => sumDirectTrialBalanceColumns(directRows), [directRows]);
  // Keep the four financial pairs equal without clipping long values on narrow screens.
  // rem units follow text zoom; the print stylesheet supplies its own paper width.
  const minimumTableWidth = useMemo(() => {
    const displayed = [columnTotals, ...rows.map(trialBalanceColumns),
      ...CATEGORIES.map(category => sumDirectTrialBalanceColumns(directRows.filter(row => row.type === category)))];
    let magnitude = 0, negative = false;
    for (const row of displayed) for (const key of TRIAL_BALANCE_COLUMNS) {
      magnitude = Math.max(magnitude, Math.abs(row[key]));
      negative ||= row[key] < 0;
    }
    const characters = formatCurrency(magnitude, fmtLocale).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').length + Number(negative);
    return `${Math.max(64, (characters * 0.625 + 1.125) * 10)}rem`;
  }, [columnTotals, rows, directRows, fmtLocale]);
  const columnGroups = isAr ? ['رصيد أول المدة','حركة الفترة','المجاميع','الأرصدة الختامية'] : ['Opening balances','Period movements','Totals','Closing balances'];
  const columnLabels = isAr ? ['أول المدة — مدين','أول المدة — دائن','حركة — مدين','حركة — دائن','مجاميع — مدين','مجاميع — دائن','رصيد — مدين','رصيد — دائن'] : ['Opening Debit','Opening Credit','Period Debit','Period Credit','Total Debit','Total Credit','Closing Debit','Closing Credit'];
  function handleExport() {
    if (!ready || !data) return;
    downloadCSV([
      [reportTitle('trial', isAr)], [isAr ? 'العرض' : 'Presentation',isAr ? 'بالمجاميع والأرصدة' : 'Totals and balances'],
      ...(agencyName ? [[isAr ? 'الوكالة' : 'Agency', /^[=+\-@]/.test(agencyName) ? `'${agencyName}` : agencyName]] : []),
      [isAr ? 'كما في تاريخ' : 'As of date',data.asOf], ...(data.from ? [[isAr ? 'من تاريخ' : 'From',data.from]] : [[isAr ? 'نطاق الافتتاحي' : 'Opening scope',isAr ? 'الافتتاحي المسجل؛ الحركة تراكمية دون بداية محددة' : 'Recorded opening; cumulative movements without a selected start date']]),
      [isAr ? 'مستوى عرض الحسابات' : 'Account display depth',reportDepth === 'all' ? (isAr ? 'الكل' : 'All') : reportDepth],
      [isAr ? 'العملة' : 'Currency','SAR'],[isAr?'أساس الإجمالي':'Total basis',isAr?'الحسابات المباشرة فقط؛ الصفوف التجميعية لا تجمع مرة أخرى':'Direct accounts only; hierarchy summaries are not added again'],
      [...(isAr ? ['الكود','الحساب','المستوى','نوع السطر'] : ['Code','Account','Level','Row Type']),...columnLabels],
      ...rows.map(row=>{const values=trialBalanceColumns(row);return [row.code,isAr ? row.nameAr : row.nameEn || row.nameAr,row.level,row.isSummary ? (isAr ? 'تجميعي' : 'Summary') : (isAr ? 'ترحيلي' : 'Posting'),...TRIAL_BALANCE_COLUMNS.map(key=>values[key]/100)]}),
      ['',isAr ? 'الإجمالي الكلي' : 'Grand Total','','',...TRIAL_BALANCE_COLUMNS.map(key=>columnTotals[key]/100)],
    ],reportFileName('trial',isAr,`${data.from ? data.from+'-' : ''}${data.asOf}`));
  }

  function savePdf() {
    if(!ready||!data||pdfBusy)return;
    const heading=reportHeading('trial',isAr,{kind:'asOf',asOf:data.asOf,from:data.from||undefined});
    heading.lines.push(`${isAr?'مستوى عرض الحسابات':'Account display depth'}: ${reportDepth==='all'?(isAr?'الكل':'All'):reportDepth}`);
    if(!data.from)heading.lines.push(isAr?'عرض تراكمي؛ الافتتاحي المسجل بدليل الحسابات':'Cumulative view; recorded account openings');
    const numbers=(row:TrialBalanceAmounts)=>{const values=trialBalanceColumns(row);return TRIAL_BALANCE_COLUMNS.map(key=>values[key])};
    const model:TrialPdfModel={isAr,agencyName,title:heading.title,lines:heading.lines,warning:balanceWarning,totals:TRIAL_BALANCE_COLUMNS.map(key=>columnTotals[key]),groups:CATEGORIES.flatMap(category=>{
      const accounts=rows.filter(row=>row.type===category);if(!accounts.length)return [];
      return [{label:isAr?CATEGORY_META[category].labelAr:CATEGORY_META[category].labelEn,amounts:numbers(sumDirectTrialBalanceColumns(directRows.filter(row=>row.type===category))),rows:accounts.map(row=>({code:row.code,name:isAr?row.nameAr:row.nameEn||row.nameAr,level:row.level,summary:row.isSummary,amounts:numbers(row)}))}];
    })};
    const filename=reportFileName('trial',isAr,`${data.from?data.from+'-':''}${data.asOf}`).replace(/\.csv$/,'.pdf');
    setPdfBusy(true);setPdfError('');
    void runOutput(async signal=>{
      const pdf=await import('@/lib/trial-balance-pdf');signal.throwIfAborted();
      const fonts=await pdf.loadTrialPdfFonts(signal);signal.throwIfAborted();
      const blob=pdf.createTrialBalancePdf(model,pdfPaper,fonts);
      return ()=>pdf.downloadPdf(blob,filename);
    },()=>setPdfError(isAr?'تعذّر حفظ PDF. تحقق من الاتصال وحجم الورق وصلاحية التقرير، أو استخدم حفظ PDF في Chrome.':'Unable to save PDF. Check the connection, paper size and report access, or use Chrome Save as PDF.')).finally(()=>setPdfBusy(false));
  }

  const number = (amount:number,zeroDash=true) => <bdi dir="ltr" data-trial-number className="block text-right tabular-nums">{amount || !zeroDash ? formatCurrency(amount,fmtLocale) : '—'}</bdi>;
  return (
    <div data-trial-output className="space-y-5">
      {ready && <FinancialReportHeader id="trial" isAr={isAr} period={{kind:"asOf",asOf:data!.asOf,from:data!.from || undefined}} details={[`${isAr?'مستوى عرض الحسابات':'Account display depth'}: ${reportDepth==='all'?(isAr?'الكل':'All'):reportDepth}`, ...(!data!.from ? [isAr?'عرض تراكمي؛ الافتتاحي المسجل بدليل الحسابات':'Cumulative view; recorded account openings']:[])]} />}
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
          <label className="grid gap-1 text-xs text-content-secondary">{isAr?'حجم ورق PDF':'PDF paper size'}
            <select aria-label={isAr?'حجم ورق PDF':'PDF paper size'} value={pdfPaper} disabled={pdfBusy} onChange={event=>setPdfPaper(event.target.value as PdfPaper)} className="rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-sm"><option value="a4">A4</option><option value="letter">Letter</option></select>
          </label>
          <button type="button" disabled={!ready||pdfBusy} onClick={savePdf} className="inline-flex items-center gap-2 rounded-lg border border-surface-border bg-surface-card px-3 py-2 text-sm text-content-primary disabled:opacity-50">{pdfBusy?<Loader2 size={14} className="animate-spin"/>:<Download size={14}/>} {isAr?'حفظ PDF':'Save PDF'}</button>
          <button
            onClick={handleExport}
            disabled={!ready}
            className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-sm font-medium text-slate-600 hover:bg-slate-50 transition-colors disabled:opacity-50 inline-flex items-center gap-2"
          >
            <Download size={14} />
            {isAr ? 'تصدير CSV' : 'Export CSV'}
          </button>


        </div>
      </Card>

      {pdfError&&<p role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-700 print:hidden">{pdfError}</p>}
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
            : balanceWarning}
        </div>
      )}

      {ready && <dl data-trial-mobile-summary className="grid grid-cols-2 gap-3 text-sm sm:hidden print:hidden">{[
        [isAr?'المجاميع — مدين':'Totals — Debit',columnTotals.totalDebit],
        [isAr?'المجاميع — دائن':'Totals — Credit',columnTotals.totalCredit],
        [isAr?'الأرصدة الختامية — مدين':'Closing balances — Debit',columnTotals.balanceDebit],
        [isAr?'الأرصدة الختامية — دائن':'Closing balances — Credit',columnTotals.balanceCredit],
      ].map(([label,amount])=><div key={String(label)} className="rounded-xl border border-surface-border bg-surface-card p-3"><dt className="text-content-secondary">{label}</dt><dd className="mt-1 font-semibold">{number(Number(amount),false)}</dd></div>)}</dl>}
      {/* ── Table ─────────────────────────────────────────────────────────── */}
      {data && (
        <Card padding="none">
          <MetricInfo isAr={isAr}><p className="px-5 py-3 text-xs text-slate-600">
            {isAr
              ? 'أول المدة يشمل الافتتاحي المسجل وصافي القيود السابقة لتاريخ البداية. الحركة تشمل القيود المرحلة والعكس. المجاميع = أول المدة + الحركة لكل جانب؛ الأرصدة هي صافي الفرق لكل حساب. دون تاريخ بداية، تكون الحركة تراكمية والافتتاحي هو المسجل بدليل الحسابات. الإجمالي يجمع الحسابات المباشرة دون تكرار صفوفها التجميعية.'
              : 'Opening includes recorded balances and net entries before the start date. Movements include postings and reversals. Totals add opening and movements on each side; closing balances net each account. Without a start date, movements are cumulative and opening is the recorded account opening. Totals sum direct accounts without adding hierarchy summaries again.'}
          </p></MetricInfo>
          <ReportTableRegion isAr={isAr} label={isAr?'جدول ميزان المراجعة':'Trial balance table'}>
            <table data-trial-balance-table style={{minWidth:minimumTableWidth}} className="w-full table-fixed text-sm">
              <colgroup><col style={{width:'5%'}}/><col style={{width:'15%'}}/></colgroup>{columnGroups.map(group=><colgroup key={group}><col style={{width:'10%'}}/><col style={{width:'10%'}}/></colgroup>)}
              <thead>
                <tr className="bg-surface-elevated text-content-primary border-b border-surface-border">
                  <th scope="col" rowSpan={2} className="p-2 text-start">{isAr?'الكود':'Code'}</th>
                  <th scope="col" rowSpan={2} className="p-2 text-start">{isAr?'اسم الحساب':'Account name'}</th>
                  {columnGroups.map(group=><th scope="colgroup" colSpan={2} key={group} className="border-s border-surface-border p-2 text-center">{group}</th>)}
                </tr>
                <tr className="bg-surface-elevated text-content-secondary border-b border-surface-border">{TRIAL_BALANCE_COLUMNS.map((key,i)=><th scope="col" data-trial-column={key} key={key} className={cn("p-2 text-right",i%2===0&&"border-s border-surface-border")}>{isAr?(i%2?'دائن':'مدين'):(i%2?'Credit':'Debit')}</th>)}</tr>
              </thead>

              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-16 text-center text-sm text-slate-400">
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
                    const catAmounts = sumDirectTrialBalanceColumns(directCatRows);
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
                          {TRIAL_BALANCE_COLUMNS.map((key,index)=><td data-trial-column={key} key={key} className={cn('px-2 py-2.5 text-right font-mono text-content-primary',index%2===0&&'border-s border-surface-border',index>=6?'font-bold':'font-semibold')}>{number(catAmounts[key])}</td>)}
                        </tr>

                        {/* Account rows */}
                        {isOpen && catRows.map(r => {
                          const amounts = trialBalanceColumns(r);
                          return (
                            <tr key={r.code} className={cn('border-b border-slate-50 hover:bg-slate-50/40 transition-colors', r.isSummary && 'bg-slate-50/60 font-semibold')}>
                              <td className="ps-5 pe-3 py-2.5">
                                <span className="font-mono text-xs text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">{r.code}</span>
                              </td>
                              <td className="pe-3 py-2.5 text-slate-700" style={{ paddingInlineStart: `${24 + Math.max(0, r.level - 1) * 16}px`, '--trial-indent': `${1+Math.min(6,Math.max(0,r.level-1))*1.5}mm` } as CSSProperties}>
                                {isAr ? r.nameAr : (r.nameEn || r.nameAr)}
                                <span className="print:hidden ms-2 text-[10px] font-normal text-slate-400">{isAr ? `م${r.level}` : `L${r.level}`}</span>
                              </td>
                              {TRIAL_BALANCE_COLUMNS.map((key,index)=><td data-trial-column={key} key={key} className={cn('px-2 py-2.5 text-right font-mono text-content-primary',index%2===0&&'border-s border-surface-border',index>=6?'font-semibold':'text-xs')}>{number(amounts[key])}</td>)}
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
                  {TRIAL_BALANCE_COLUMNS.map((key,index)=><td data-trial-column={key} key={key} className={cn('px-2 py-3.5 text-right font-black font-mono',index%2===0&&'border-s border-surface-border',isBalanced?'text-brand-700':'text-red-600')}>{number(columnTotals[key],false)}</td>)}
                </tr>
              </tfoot>
            </table>
          </ReportTableRegion>
        </Card>
      )}
    </div>
  );
}
