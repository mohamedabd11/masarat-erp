'use client';

import { useState } from 'react';
import { useWorkspaceRead } from '@/hooks/useWorkspaceRead';
import { useReportOutput } from '@/hooks/useReportOutput';
import { ReadRecovery } from '@/components/ui/ReadRecovery';
import { todayIsoDate, validateReportRange } from '@/lib/report-dates';
import { formatCurrency } from '@/lib/utils';
import type { equityMovement } from '@/lib/equity-movement';

type Movement = ReturnType<typeof equityMovement>;
interface Report {
  period: { from: string; to: string }; comparisonPeriod: { from: string; to: string };
  currency: string; current: Movement; comparison: Movement;
}

export function EquityMovementTab({ isAr, fmtLocale }: { isAr: boolean; fmtLocale: string }) {
  const [range, setRange] = useState(() => ({ from: `${todayIsoDate().slice(0, 4)}-01-01`, to: todayIsoDate() }));
  const [query, setQuery] = useState(range);
  const read = useWorkspaceRead<Report>(`/api/reports/equity-movement?from=${query.from}&to=${query.to}`, 'reports', 'finance');
  const { downloadCSV, printReport } = useReportOutput('standard', isAr, JSON.stringify(query));
  const data = range.from === query.from && range.to === query.to ? read.data : null;
  const header = isAr ? ['الحساب', 'الرصيد الافتتاحي', 'صافي الحركة', 'الرصيد الختامي'] : ['Account', 'Opening', 'Net movement', 'Closing'];
  function csv() {
    if (!data || read.error) return;
    const section = (title: string, period: Report['period'], report: Movement) => [
      [title, period.from, period.to, 'SAR'], header,
      ...report.rows.map(row => [isAr ? row.nameAr : row.nameEn || row.nameAr, row.opening / 100, row.movement / 100, row.closing / 100]),
      [isAr ? 'الإجمالي' : 'Total', report.totals.opening / 100, report.totals.movement / 100, report.totals.closing / 100],
      [isAr ? 'فرق المطابقة' : 'Reconciliation difference', '', '', report.difference / 100],
    ];
    downloadCSV([
      [isAr ? 'ورقة ربط حقوق الملكية بالأستاذ — ليست حزمة قوائم معتمدة' : 'Equity ledger bridge — not an approved financial statement package'],
      ...section(isAr ? 'الفترة الحالية' : 'Current period', data.period, data.current), [],
      ...section(isAr ? 'الفترة المقارنة' : 'Comparative period', data.comparisonPeriod, data.comparison),
    ], `equity-movement-${query.from}-${query.to}.csv`);
  }
  function table(title: string, period: Report['period'], report: Movement) {
    return <section className="space-y-3">
      <h3 className="font-bold text-content-primary">{title} · <bdi>{period.from} — {period.to}</bdi> · SAR</h3>
      <div className="overflow-x-auto rounded-xl border border-surface-border">
        <table className="min-w-full text-sm">
          <thead className="bg-surface-elevated text-content-secondary"><tr>{header.map(label => <th key={label} className="px-4 py-3 text-start">{label}</th>)}</tr></thead>
          <tbody>{report.rows.map(row => <tr key={row.code} className="border-t border-surface-border">
            <th className="px-4 py-3 text-start font-medium text-content-primary">
              {row.code === 'unclosed-result' ? (isAr ? 'الربح / الخسارة غير المقفلة' : 'Unclosed profit / loss') : <><bdi>{row.code}</bdi> · {isAr ? row.nameAr : row.nameEn || row.nameAr}</>}
            </th>
            {[row.opening, row.movement, row.closing].map((value, index) => <td key={index} className="whitespace-nowrap px-4 py-3 font-mono text-content-primary"><bdi>{formatCurrency(value, fmtLocale)}</bdi></td>)}
          </tr>)}</tbody>
          <tfoot className="bg-surface-elevated font-bold text-content-primary"><tr><th className="px-4 py-3 text-start">{isAr ? 'إجمالي حقوق الملكية' : 'Total equity'}</th>
            {[report.totals.opening, report.totals.movement, report.totals.closing].map((value, index) => <td key={index} className="whitespace-nowrap px-4 py-3"><bdi>{formatCurrency(value, fmtLocale)}</bdi></td>)}
          </tr></tfoot>
        </table>
      </div>
      <p role={report.reconciled ? undefined : 'alert'} className={report.reconciled ? 'text-sm text-content-secondary' : 'text-sm text-red-600'}>
        {isAr ? 'الافتتاحي + صافي الحركة = الختامي؛ فرق المطابقة: ' : 'Opening + net movement = closing; difference: '}<bdi>{formatCurrency(report.difference, fmtLocale)}</bdi>
      </p>
    </section>;
  }
  return <div className="space-y-6">
    <div className="flex flex-wrap items-end gap-3 print:hidden">
      <label className="text-sm text-content-secondary">{isAr ? 'من' : 'From'}<input type="date" className="ms-2 rounded-lg border bg-surface-card p-2 text-content-primary" value={range.from} onChange={event => setRange({ ...range, from: event.target.value })} /></label>
      <label className="text-sm text-content-secondary">{isAr ? 'إلى' : 'To'}<input type="date" className="ms-2 rounded-lg border bg-surface-card p-2 text-content-primary" value={range.to} onChange={event => setRange({ ...range, to: event.target.value })} /></label>
      <button type="button" disabled={!validateReportRange(range.from, range.to).valid} className="rounded-lg border px-4 py-2 text-content-primary disabled:opacity-60" onClick={() => { setQuery({ ...range }); read.retry(); }}>{isAr ? 'تحديث' : 'Refresh'}</button>
      <button type="button" disabled={!data || !!read.error} className="rounded-lg border px-4 py-2 text-content-primary disabled:opacity-60" onClick={csv}>{isAr ? 'تصدير CSV' : 'Export CSV'}</button>
      <button type="button" disabled={!data || !!read.error} className="rounded-lg border px-4 py-2 text-content-primary disabled:opacity-60" onClick={printReport}>{isAr ? 'طباعة' : 'Print'}</button>
    </div>
    <p className="rounded-xl border border-surface-border bg-surface-elevated p-4 text-sm text-content-secondary">
      {isAr ? 'ورقة ربط حسابات حقوق الملكية بالأستاذ، مع رصيد الربح أو الخسارة غير المقفلة ومقارنة الفترة نفسها من السنة السابقة. تتضمن القيود المرحلة والإقفالات والأرصدة الافتتاحية المسجلة؛ تحقّق من تاريخ اعتماد الأرصدة الافتتاحية قبل الاعتماد على المقارنة. لا تصنف تلقائيًا مساهمات الملاك أو توزيعاتهم أو الدخل الشامل الآخر؛ ليست بديلًا لقائمة التغيرات المعتمدة أو الإيضاحات وفق IFRS للمنشآت الصغيرة والمتوسطة.'
        : 'Ledger bridge for equity accounts and unclosed profit or loss, with the same period of the previous year. Includes posted entries, closing transfers and recorded opening balances; confirm the opening-balance approval date before relying on comparatives. Owner contributions, distributions and OCI are not automatically classified. This does not replace an approved statement of changes in equity or IFRS for SMEs notes.'}
    </p>
    <ReadRecovery retained={!!data} error={read.error} pending={read.refreshing} retry={read.retry} isAr={isAr}>
      {data ? <>{table(isAr ? 'الفترة الحالية' : 'Current period', data.period, data.current)}{table(isAr ? 'الفترة المقارنة' : 'Comparative period', data.comparisonPeriod, data.comparison)}</>
        : <p className="text-content-secondary">{range.from !== query.from || range.to !== query.to ? (isAr ? 'حدّث التقرير لعرض الفترة المختارة.' : 'Refresh to view the selected period.') : (isAr ? 'جارٍ تحميل حركة حقوق الملكية…' : 'Loading equity movement…')}</p>}
    </ReadRecovery>
  </div>;
}
