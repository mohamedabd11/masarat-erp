'use client';

import Link from 'next/link';
import { useLocale } from 'next-intl';
import { useState } from 'react';
import { Card } from '@/components/ui/Card';
import { ReadRecovery } from '@/components/ui/ReadRecovery';
import { ReportRangeFeedback } from '@/components/reports/ReportRangeFeedback';
import { useReportOutput } from '@/hooks/useReportOutput';
import { useWorkspaceRead } from '@/hooks/useWorkspaceRead';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { previousReportYear, reportRangeIssue, todayIsoDate } from '@/lib/report-dates';
import { reportAgencyName, reportCurrencyLabel } from '@/lib/report-heading';
import { formatCurrency } from '@/lib/utils';
import { financialDraftComparisons } from '@/lib/financial-draft-presentation';
import type { FinancialStatementDraft, FinancialStatementPeriod } from '@/lib/financial-statement-draft';

export default function FinancialStatementsPage() {
  const locale = useLocale(), isAr = locale === 'ar';
  const { isLoading, canAccess, reportSubject, reportAgencyNames } = useSubscription();
  if (isLoading) return <p role="status">{isAr ? 'جارٍ التحقق من صلاحية التقارير…' : 'Checking report access…'}</p>;
  if (!reportSubject || !canAccess('reports')) {
    return <Card><p role="alert">{isAr ? 'التقارير المالية غير متاحة لهذا الحساب.' : 'Financial reports are unavailable for this account.'}</p></Card>;
  }
  return <Draft key={reportSubject} locale={locale} agencyName={reportAgencyName(reportAgencyNames, isAr)} />;
}

function Draft({ locale, agencyName }: { locale: string; agencyName: string }) {
  const isAr = locale === 'ar', fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const t = (ar: string, en: string) => isAr ? ar : en;
  const title = t('مسودة حزمة القوائم المالية', 'Draft financial statements');
  const [input, setInput] = useState(() => {
    const to = todayIsoDate(), from = `${to.slice(0, 4)}-01-01`;
    return { from, to, compareFrom: previousReportYear(from), compareTo: previousReportYear(to) };
  });
  const [applied, setApplied] = useState(input);
  const issue = reportRangeIssue(input.from, input.to);
  const compareIssue = reportRangeIssue(input.compareFrom, input.compareTo);
  const overlap = !issue && !compareIssue && input.compareTo >= input.from;
  const unapplied = Object.keys(input).some(key => input[key as keyof typeof input] !== applied[key as keyof typeof input]);
  const query = new URLSearchParams(applied).toString();
  const read = useWorkspaceRead<FinancialStatementDraft>(`/api/reports/financial-statements?${query}`, 'reports', 'finance');
  const data = unapplied ? null : read.data;
  const ready = !!data?.current && !read.error && !read.refreshing;
  const { downloadCSV, printReport } = useReportOutput('standard', isAr, `financial-statements?${query}`, ready);
  const sections = data ? financialDraftComparisons(data, isAr) : [];
  const currentLabel = t('الفترة الحالية', 'Current period'), comparativeLabel = t('الفترة المقارنة', 'Comparative period');
  const range = (period: { from: string; to: string }) => `${period.from} — ${period.to}`;
  const reportLines = [reportCurrencyLabel(isAr), `${currentLabel}: ${range(applied)}`, `${comparativeLabel}: ${applied.compareFrom} — ${applied.compareTo}`];
  const money = (amount: number | null) => amount == null ? '—' : formatCurrency(amount, fmtLocale);
  const csvAmount = (amount: number | null): string | number => amount == null ? '' : amount / 100;
  const csvLabel = (value: string) => /^\s*[=+\-@]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  const description = t('مسودة من الأستاذ العام للمراجعة المحاسبية.', 'General ledger draft for accounting review.');
  const disclosuresTitle = t('أساس القراءة وما يحتاج اعتمادًا', 'Basis and outstanding accounting review');
  const disclosures = [
    t('عملة العرض الريال السعودي. تعتمد النسخة على القيود المرحلة والأرصدة الافتتاحية المسجلة. تاريخ اعتماد الافتتاحيات والسياسات التاريخية يحتاج تحققًا.', 'Presentation currency is SAR. Amounts use posted journals and recorded opening balances. The opening-balance approval date and historical policies need verification.'),
    t('المتداول وغير المتداول وتكلفة الخدمات بحسب التصنيف المسجل في دليل الحسابات. يبقى ما يحتاج تصنيفًا ظاهرًا، ويغيب مجمل الربح عند عدم اكتمال التصنيف.', 'Current/non-current and cost of services follow the recorded account classifications. Unclassified items remain visible and gross profit is unavailable when classifications are incomplete.'),
    t('أرصدة النقد من حسابي الصندوق والبنك في الأستاذ. يلزم اعتماد نطاق معادلات النقد والنقد المقيد وأموال العملاء، ومعالجة المعاملات المختلطة وغير النقدية.', 'Cash balances come from cash and bank ledger accounts. Review the scope of cash equivalents, restricted cash, customer funds, and mixed or non-cash transactions.'),
    t('تحتاج معاملات الملاك والتوزيعات وتصنيف الاحتياطيات إلى مستندات. تعرِض المصفوفة الإقفالات والنتيجة كما تظهر في الأستاذ.', 'Owner transactions, distributions and reserve classifications require supporting records. The matrix shows closing entries and profit or loss as recorded in the ledger.'),
    t('إطار العمل المستهدف هو IFRS للمنشآت الصغيرة والمتوسطة المعتمد في السعودية. يلزم حسم الأهلية والإصدار المنطبق، وتقييم انطباق الدخل الشامل الآخر، واعتماد سياسات الإيراد للأصيل والوكيل والاستمرارية والأطراف ذات العلاقة.', 'The target framework is the Saudi-endorsed IFRS for SMEs. Confirm eligibility and the applicable edition, assess whether other comprehensive income applies, and review principal versus agent revenue, going concern, and related parties.'),
  ];
  const gaps: string[] = [];
  if (data && !data.comparison) gaps.push(t('الفترة المقارنة بلا قيود مرحلة حتى تاريخ القطع. خلاياها غير متاحة.', 'No posted journals through the comparative cutoff. Comparative amounts are unavailable.'));
  if (data?.firstPostedDate) gaps.push(`${t('أقدم قيد مرحّل حتى تاريخ قطع المسودة', 'Earliest posted journal through the draft cutoff')}: ${data.firstPostedDate}`);
  for (const [label, statement] of [[currentLabel, data?.current], [comparativeLabel, data?.comparison]] as const) {
    if (statement && !statement.cash.isReconciled) gaps.push(`${label} · ${t('التدفقات تحتاج مطابقة أو تصنيفًا.', 'Cash flows require reconciliation or classification.')}`);
    if (statement && !statement.position.balanced) gaps.push(`${label} · ${t('المركز المالي غير متوازن.', 'Financial position is out of balance.')}`);
    if (statement && statement.equity.classificationPending) gaps.push(`${label} · ${t('توجد قيود ملكية خارج الإقفال تحتاج تصنيفًا.', 'Non-closing equity entries require classification.')}`);
    if (statement && statement.equity.resultDifference !== 0) gaps.push(`${label} · ${t('فرق بين نتيجة الفترة في مصفوفة الملكية وقائمة الربح أو الخسارة', 'Difference between profit or loss in the equity matrix and income statement')}: ${money(statement.equity.resultDifference)}`);
  }

  const equityTitle = t('مصفوفة تغيرات حقوق الملكية للمراجعة', 'Changes in equity — review matrix');
  const equityHead = [t('المكون', 'Component'), t('أول المدة', 'Opening'), t('نتيجة الفترة', 'Period result'),
    t('قيود الإقفال', 'Closing entries'), t('حركة تحتاج تصنيفًا', 'Movement pending classification'), t('آخر المدة', 'Closing')];
  type EquityAmounts = FinancialStatementPeriod['equity']['totals'];
  const equityAmounts = (row: EquityAmounts) => [row.opening, row.periodResult, row.closingTransfer, row.pendingClassification, row.closing];
  const equityName = (row: FinancialStatementPeriod['equity']['rows'][number]) => isAr ? row.nameAr : row.nameEn || row.nameAr;
  const equityPeriods = data ? [
    { label: currentLabel, period: data.period, statement: data.current },
    { label: comparativeLabel, period: data.comparisonPeriod, statement: data.comparison },
  ] : [];

  function exportDraft() {
    if (!ready) return;
    downloadCSV([[title], [description], [t('الوكالة', 'Agency'), csvLabel(agencyName)],
      ...reportLines.map(line => [line]),
      ...sections.flatMap(section => [[], [section.title], [t('البند', 'Line item'), currentLabel, comparativeLabel],
        ...section.rows.map(row => [csvLabel(row.label), csvAmount(row.current), csvAmount(row.comparative)])]),
      [], [equityTitle], ...equityPeriods.flatMap(({ label, period, statement }) => statement ? [[label, period.from, period.to], equityHead,
        ...statement.equity.rows.map(row => [csvLabel(row.code === 'unclosed-result' ? equityName(row) : `${row.code} · ${equityName(row)}`), ...equityAmounts(row).map(csvAmount)]),
        [t('الإجمالي', 'Total'), ...equityAmounts(statement.equity.totals).map(csvAmount)],
        [t('فرق المطابقة', 'Reconciliation difference'), csvAmount(statement.equity.difference)]] : [[label, t('غير متاحة', 'Unavailable')]]),
      [], [disclosuresTitle], ...[...gaps, ...disclosures].map(item => [item])], `financial-statements-draft-${applied.from}-${applied.to}.csv`);
  }

  const cellStyle = 'border-b border-surface-border px-3 py-2';
  const amountStyle = `${cellStyle} text-right tabular-nums whitespace-nowrap`;
  const dateFields = [
    ['from', t('بداية الفترة', 'Period start')], ['to', t('نهاية الفترة', 'Period end')],
    ['compareFrom', t('بداية المقارنة', 'Comparative start')], ['compareTo', t('نهاية المقارنة', 'Comparative end')],
  ] as const;
  return <div data-report-output className="space-y-5">
    <Link className="text-sm text-brand-700 print:hidden" href={`/${locale}/reports`}>{t('العودة إلى التقارير', 'Back to reports')}</Link>
    <form className="flex flex-wrap items-end gap-3 print:hidden" onSubmit={event => { event.preventDefault(); if (!issue && !compareIssue && !overlap) { if (unapplied) setApplied(input); else read.retry(); } }}>
      {dateFields.map(([key, label]) => <label key={key} className="grid gap-1 text-sm">{label}
        <input className="rounded-lg border border-surface-border bg-surface-card px-2 py-1" type="date" lang={locale} dir="ltr" required
          value={input[key]} onChange={event => setInput({ ...input, [key]: event.target.value })} />
      </label>)}
      <button type="button" disabled={!!issue} className="rounded-lg border border-surface-border px-3 py-2 text-sm" onClick={() => setInput({ ...input, compareFrom: previousReportYear(input.from), compareTo: previousReportYear(input.to) })}>{t('الفترة نفسها من السنة السابقة', 'Same period in prior year')}</button>
      <button type="submit" disabled={!!issue || !!compareIssue || overlap} className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{t('عرض المسودة', 'View draft')}</button>
    </form>
    <ReportRangeFeedback from={input.from} to={input.to} isAr={isAr} unapplied={unapplied} />
    {compareIssue && <ReportRangeFeedback from={input.compareFrom} to={input.compareTo} isAr={isAr} />}
    {overlap && <p role="alert">{t('يجب أن تنتهي المقارنة قبل بداية الفترة الحالية.', 'The comparative period must end before the current period starts.')}</p>}
    <div className="flex flex-wrap gap-3 print:hidden">
      <button disabled={!ready} onClick={exportDraft} className="rounded-lg border border-surface-border px-3 py-2 text-sm disabled:opacity-50">{t('تصدير CSV', 'Export CSV')}</button>
      <button disabled={!ready} onClick={() => printReport()} className="rounded-lg border border-surface-border px-3 py-2 text-sm disabled:opacity-50">{t('طباعة المسودة', 'Print draft')}</button>
    </div>
    <section role="tabpanel" aria-label={title} className="space-y-5">
      <header className="space-y-1 text-center" data-print-redundant data-financial-report-header data-report-lines={JSON.stringify(reportLines)}>
        {agencyName && <p className="font-semibold"><bdi>{agencyName}</bdi></p>}
        <h1 className="text-2xl font-bold">{title}</h1>
        {reportLines.map(line => <p key={line} className="text-sm text-content-secondary"><bdi>{line}</bdi></p>)}
      </header>
      <p className="font-semibold">{description}</p>
      <ReadRecovery retained={!!data} error={read.error} pending={read.refreshing} retry={read.retry} isAr={isAr}>
        {!unapplied && read.loading && <p role="status">{t('جارٍ إعداد مسودة القوائم…', 'Loading the draft statements…')}</p>}
        {data && !data.current && <p>{t('لا توجد قيود مرحلة حتى تاريخ القطع للفترة الحالية.', 'There are no posted journals through the current cutoff.')}</p>}
        {data?.current && <>
          {gaps.map(gap => <p className="text-sm font-semibold" role="note" key={gap}>{gap}</p>)}
          {sections.map(section => <section key={section.key} className="space-y-2">
            <h2 className="text-lg font-semibold">{section.title}</h2>
            <div className="overflow-x-auto"><table className="w-full text-sm" aria-label={section.title}>
              <thead><tr><th className={`${cellStyle} text-start`}>{t('البند', 'Line item')}</th><th className={amountStyle}>{currentLabel}</th><th className={amountStyle}>{comparativeLabel}</th></tr></thead>
              <tbody>{section.rows.map(row => <tr key={row.key} className={row.emphasis ? 'font-semibold' : undefined}>
                <th scope="row" className={`${cellStyle} text-start ${row.emphasis ? '' : 'font-normal'}`}><bdi>{row.label}</bdi></th>
                <td className={amountStyle}><bdi>{money(row.current)}</bdi></td><td className={amountStyle}><bdi>{money(row.comparative)}</bdi></td>
              </tr>)}</tbody>
            </table></div>
          </section>)}
          <section className="space-y-3"><h2 className="text-lg font-semibold">{equityTitle}</h2>
            {equityPeriods.map(({ label, period, statement }) => statement && <section key={label} className="space-y-1">
              <h3 className="font-semibold">{label} · <bdi>{range(period)}</bdi></h3>
              <div className="overflow-x-auto"><table className="w-full text-sm" aria-label={`${equityTitle} — ${label}`}>
                <thead><tr>{equityHead.map((column, index) => <th className={index ? amountStyle : `${cellStyle} text-start`} key={column}>{column}</th>)}</tr></thead>
                <tbody>{statement.equity.rows.map(row => <tr key={row.code}>
                  <th scope="row" className={`${cellStyle} text-start font-normal`}><bdi>{row.code === 'unclosed-result' ? equityName(row) : `${row.code} · ${equityName(row)}`}</bdi></th>
                  {equityAmounts(row).map((value, index) => <td className={amountStyle} key={index}><bdi>{money(value)}</bdi></td>)}
                </tr>)}</tbody>
                <tfoot><tr className="font-semibold"><th className={`${cellStyle} text-start`}>{t('الإجمالي', 'Total')}</th>
                  {equityAmounts(statement.equity.totals).map((value, index) => <td className={amountStyle} key={index}><bdi>{money(value)}</bdi></td>)}
                </tr></tfoot>
              </table></div>
              <p className="text-sm">{t('فرق المطابقة', 'Reconciliation difference')} · <bdi>{money(statement.equity.difference)}</bdi></p>
            </section>)}
          </section>
          <section className="space-y-2"><h2 className="text-lg font-semibold">{disclosuresTitle}</h2>
            <ul className="list-disc space-y-2 ps-5 text-sm">{disclosures.map(item => <li key={item}>{item}</li>)}</ul>
          </section>
        </>}
      </ReadRecovery>
    </section>
  </div>;
}
