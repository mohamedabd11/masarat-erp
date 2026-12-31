'use client';

import Link from 'next/link';
import { useLocale } from 'next-intl';
import { useEffect, useState } from 'react';
import { readDraftLocation, saveDraftLocation, type DraftPeriods } from '@/lib/financial-draft-location';
import { FinancialReviewPanel } from '@/components/reports/FinancialReviewPanel';
import { FINANCIAL_NOTES, EQUITY_MOVEMENTS } from '@/lib/financial-review-model';
import { AppLoadingState } from '@/components/ui/AppLoadingState';
import { Card } from '@/components/ui/Card';
import { ReadRecovery } from '@/components/ui/ReadRecovery';
import { ReportRangeFeedback } from '@/components/reports/ReportRangeFeedback';
import { useReportOutput } from '@/hooks/useReportOutput';
import { useWorkspaceRead } from '@/hooks/useWorkspaceRead';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { previousReportYear, reportRangeIssue } from '@/lib/report-dates';
import { reportAgencyName, reportCurrencyLabel } from '@/lib/report-heading';
import { formatCurrency } from '@/lib/utils';
import { financialDraftComparisons } from '@/lib/financial-draft-presentation';
import type { FinancialStatementDraft, FinancialStatementPeriod } from '@/lib/financial-statement-draft';

export default function FinancialStatementsPage() {
  const locale = useLocale(), isAr = locale === 'ar';
  const { isLoading, canAccess, reportSubject, reportAgencyNames } = useSubscription();
  if (isLoading) return <AppLoadingState locale={locale}/>;
  if (!reportSubject || !canAccess('reports')) {
    return <Card><p role="alert">{isAr ? 'التقارير المالية غير متاحة لهذا الحساب.' : 'Financial reports are unavailable for this account.'}</p></Card>;
  }
  return <Draft key={reportSubject} subject={reportSubject} locale={locale} agencyName={reportAgencyName(reportAgencyNames, isAr)} />;
}

function Draft({ locale, agencyName, subject }: { locale: string; agencyName: string; subject:string }) {
  const isAr = locale === 'ar', fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const t = (ar: string, en: string) => isAr ? ar : en;
  const title = t('مسودة حزمة القوائم المالية', 'Draft financial statements');
  const [initial] = useState(()=>readDraftLocation(subject));
  const [input, setInputState]=useState(initial.input),[applied,setApplied]=useState(initial.applied);
  function setInput(next:DraftPeriods){setInputState(next);saveDraftLocation(subject,next,applied)}
  useEffect(()=>{const restore=()=>{const next=readDraftLocation(subject);setInputState(next.input);setApplied(next.applied)};window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore)},[subject]);
  const issue = reportRangeIssue(input.from, input.to);
  const compareIssue = reportRangeIssue(input.compareFrom, input.compareTo);
  const overlap = !issue && !compareIssue && input.compareTo >= input.from;
  const unapplied = Object.keys(input).some(key => input[key as keyof typeof input] !== applied[key as keyof typeof input]);
  const query = new URLSearchParams(applied).toString();
  const read = useWorkspaceRead<FinancialStatementDraft>(`/api/reports/financial-statements?${query}`, 'reports', 'finance');
  const data = unapplied ? null : read.data;
  const ready = !!data?.current && !read.error && !read.refreshing;
  const { downloadCSV, printReport } = useReportOutput('standard', isAr, `financial-statements?${query}&locale=${locale}`, ready);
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

  const noteStatus=(status:string)=>status==='draft'?t('مسودة','Draft'):status==='reviewed'?t('مراجع بمستند','Reviewed with evidence'):t('غير منطبق بمراجعة','Not applicable per review');
  const noteRows=FINANCIAL_NOTES.map(note=>{
    const render=(key:'current'|'comparison')=>{const record=data?.reviews?.[key]?.review.notes[note.id];const text=record?(isAr?record.ar||record.en:record.en||record.ar):'';return {status:record?.status??'draft',text:text||t('لم يقدم نص المنشأة أو مرجع اعتماد؛ يحتاج مراجعة.','Entity wording or approval reference has not been supplied; review required.'),reference:record?.reference||'—'}};
    return {...note,current:render('current'),comparison:render('comparison')};
  });
  for(const [label,key,statement]of [[currentLabel,'current',data?.current],[comparativeLabel,'comparison',data?.comparison]] as const){
    if(statement?.reviewIssues?.length)gaps.push(`${label} · ${t('الإطار والإيضاحات والانطباق المحاسبي تحتاج استكمالًا؛ ليست قوائم معتمدة.','Framework, disclosures and applicability require completion; these are not approved statements.')}`);
    if(statement?.position.classificationPending)gaps.push(`${label} · ${t('تصنيف المتداول وغير المتداول غير مكتمل؛ غير المصنف ظاهر.','Current/non-current classification is incomplete; unclassified balances remain visible.')}`);
    if(statement?.income.classificationPending)gaps.push(`${label} · ${t('التصنيف غير مكتمل: تكلفة الخدمات تمثل المتاح المصنف فقط؛ مرجع العرض التشغيلي = إجمالي الإيراد ناقص حساب 5000، والفرق مبين دون تعديل النتائج.','Classification is incomplete: service costs show only the classified portion. The operating reference is total revenue less account 5000; its difference is shown without changing results.')}`);
    if(statement?.cash.mixedFinancingCount)gaps.push(`${label} · ${t('معاملات استثمار/تمويل مختلطة تحتاج مراجعة المستندات','Mixed investing/financing entries require evidence review')}: ${statement.cash.mixedFinancingCount}`);
    const framework=data?.reviews?.[key]?.review.framework;
    if(framework)gaps.push(`${label} · IFRS for SMEs: ${framework.edition==='unconfirmed'?t('لم تحسم النسخة','Edition unconfirmed'):framework.edition} · ${t('مرجع الإصدار','Edition evidence')}: ${framework.endorsementReference||t('غير مقدم','Not supplied')}`);
  }
  const equityTitle = t('قائمة التغيرات في حقوق الملكية — مسودة المراجعة', 'Statement of changes in equity — review draft');
  const equityHead = [t('المكون', 'Component'), t('أول المدة', 'Opening'), t('نتيجة الفترة', 'Period result'),
    t('قيود الإقفال', 'Closing entries'), t('حركات الملكية — تفصيل أدناه', 'Equity movements — details below'), t('آخر المدة', 'Closing')];
  type EquityAmounts = FinancialStatementPeriod['equity']['totals'];
  const equityAmounts = (row: EquityAmounts) => [row.opening, row.periodResult, row.closingTransfer, row.pendingClassification + EQUITY_MOVEMENTS.reduce((sum,key)=>sum+(row[key]??0),0), row.closing];
  const equityName = (row: FinancialStatementPeriod['equity']['rows'][number]) => isAr ? row.nameAr : row.nameEn || row.nameAr;
  const equityPeriods = data ? [
    { label: currentLabel, period: data.period, statement: data.current },
    { label: comparativeLabel, period: data.comparisonPeriod, statement: data.comparison },
  ] : [];

  const movementNames={owner_contribution:t('مساهمات الملاك','Owner contributions'),distribution:t('توزيعات ومسحوبات — مبالغ موقعة','Distributions/drawings — signed amounts'),reserve_transfer:t('تحويلات الاحتياطيات','Reserve transfers'),other_equity:t('حركات ملكية أخرى','Other equity movements'),oci:t('الدخل الشامل الآخر المثبت','Recorded OCI'),pendingClassification:t('حركة غير مصنفة — قد تتصافى إلى صفر','Unclassified movement — may net to zero')};
  const movementKinds=[...EQUITY_MOVEMENTS.filter(kind=>kind!=='oci'||data?.current?.otherComprehensiveIncome!=null||data?.comparison?.otherComprehensiveIncome!=null),'pendingClassification' as const];
  const movementAmount=(period:FinancialStatementPeriod|null|undefined,kind:typeof movementKinds[number])=>period?period.equity.totals[kind]??0:null;
  function exportDraft() {
    if (!ready) return;
    downloadCSV([[title], [description], [t('الوكالة', 'Agency'), csvLabel(agencyName)],
      ...reportLines.map(line => [line]),
      ...sections.flatMap(section => [[], [section.title], [t('البند', 'Line item'), t('إيضاح','Note'), currentLabel, comparativeLabel],
        ...section.rows.map(row => [csvLabel(row.label),row.note??'', csvAmount(row.current), csvAmount(row.comparative)])]),
      [], [equityTitle], ...equityPeriods.flatMap(({ label, period, statement }) => statement ? [[label, period.from, period.to], equityHead,
        ...statement.equity.rows.map(row => [csvLabel(row.code === 'unclosed-result' ? equityName(row) : `${row.code} · ${equityName(row)}`), ...equityAmounts(row).map(csvAmount)]),
        [t('الإجمالي', 'Total'), ...equityAmounts(statement.equity.totals).map(csvAmount)],
        [t('فرق المطابقة', 'Reconciliation difference'), csvAmount(statement.equity.difference)]] : [[label, t('غير متاحة', 'Unavailable')]]),
      [],[t('تفصيل حركات الملكية — إيضاح 5','Equity movement analysis — note 5')],...movementKinds.map(kind=>[movementNames[kind],csvAmount(movementAmount(data?.current,kind)),csvAmount(movementAmount(data?.comparison,kind))]),
      [], [disclosuresTitle], ...noteRows.flatMap(note=>[[note.id,isAr?note.ar:note.en],...[['current',note.current],['comparison',note.comparison]].map(([key,value])=>{const v=value as typeof note.current;return [key==='current'?currentLabel:comparativeLabel,noteStatus(v.status),csvLabel(v.text),csvLabel(v.reference)]})]), ...[...gaps, ...disclosures].map(item => [csvLabel(item)])], `financial-statements-draft-${applied.from}-${applied.to}.csv`);
  }

  const cellStyle = 'border-b border-surface-border px-3 py-2';
  const amountStyle = `${cellStyle} text-right tabular-nums whitespace-nowrap`;
  const dateFields = [
    ['from', t('بداية الفترة', 'Period start')], ['to', t('نهاية الفترة', 'Period end')],
    ['compareFrom', t('بداية المقارنة', 'Comparative start')], ['compareTo', t('نهاية المقارنة', 'Comparative end')],
  ] as const;
  return <div data-report-output className="space-y-5">
    <Link className="text-sm text-brand-700 print:hidden" href={`/${locale}/reports`}>{t('العودة إلى التقارير', 'Back to reports')}</Link>
    <form className="flex flex-wrap items-end gap-3 print:hidden" onSubmit={event => { event.preventDefault(); if (!issue && !compareIssue && !overlap) { if (unapplied) {setApplied(input);saveDraftLocation(subject,input,input)} else read.retry(); } }}>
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
    {data?.reviews&&<div data-document-controls className="space-y-3 print:hidden">{(['current','comparison'] as const).map(key=><FinancialReviewPanel key={`${key}:${key==='current'?applied.from:applied.compareFrom}:${key==='current'?applied.to:applied.compareTo}:${data.reviews![key].revision}`} snapshot={data.reviews![key]} period={key==='current'?{from:applied.from,to:applied.to}:{from:applied.compareFrom,to:applied.compareTo}} catalogue={data.reviewCatalogue??[]} entries={data.equityReviewEntries?.[key]??[]} isAr={isAr} onSaved={read.retry}/>)}</div>}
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
          <div data-r02-print-sections className="space-y-5">
          {sections.map(section => <section key={section.key} className="space-y-2">
            <h2 data-print-redundant className="text-lg font-semibold">{section.title}</h2>
            <div className="overflow-x-auto"><table className="w-full text-sm" data-r02-statement={section.title} aria-label={section.title}>
              <thead><tr><th className={`${cellStyle} text-start`}>{t('البند', 'Line item')}</th><th className={`${cellStyle} text-center`}>{t('إيضاح','Note')}</th><th className={amountStyle}>{currentLabel}</th><th className={amountStyle}>{comparativeLabel}</th></tr></thead>
              <tbody>{section.rows.map(row => <tr key={row.key} data-r02-keep-next={row.group||undefined} data-r02-total={row.emphasis&&!row.group||undefined} className={row.emphasis ? 'font-semibold' : undefined}>
                <th scope="row" className={`${cellStyle} text-start ${row.emphasis ? '' : 'font-normal'}`}><bdi>{row.label}</bdi></th>
                <td className={`${cellStyle} text-center`}><a href={`#r02-note-${row.note}`}>{row.note}</a></td><td className={amountStyle}><bdi>{money(row.current)}</bdi></td><td className={amountStyle}><bdi>{money(row.comparative)}</bdi></td>
              </tr>)}</tbody>
            </table></div>
          </section>)}
          <section className="space-y-3"><h2 data-print-redundant className="text-lg font-semibold">{equityTitle}</h2>
            {equityPeriods.map(({ label, period, statement }) => statement && <section key={label} className="space-y-1">
              <h3 data-print-redundant className="font-semibold">{label} · <bdi>{range(period)}</bdi></h3>
              <div className="overflow-x-auto"><table className="w-full text-sm" data-r02-statement={`${equityTitle} — ${label} · ${range(period)}`} aria-label={`${equityTitle} — ${label}`}>
                <thead><tr>{equityHead.map((column, index) => <th className={index ? amountStyle : `${cellStyle} text-start`} key={column}>{column}</th>)}</tr></thead>
                <tbody>{statement.equity.rows.map(row => <tr key={row.code}>
                  <th scope="row" className={`${cellStyle} text-start font-normal`}><bdi>{row.code === 'unclosed-result' ? equityName(row) : `${row.code} · ${equityName(row)}`}</bdi></th>
                  {equityAmounts(row).map((value, index) => <td className={amountStyle} key={index}><bdi>{money(value)}</bdi></td>)}
                </tr>)}</tbody>
                <tfoot><tr data-r02-total className="font-semibold"><th className={`${cellStyle} text-start`}>{t('الإجمالي', 'Total')}</th>
                  {equityAmounts(statement.equity.totals).map((value, index) => <td className={amountStyle} key={index}><bdi>{money(value)}</bdi></td>)}
                </tr></tfoot>
              </table></div>
              <p className="text-sm">{t('فرق المطابقة', 'Reconciliation difference')} · <bdi>{money(statement.equity.difference)}</bdi></p>
            </section>)}
          </section>
          <section className="space-y-2"><h2 data-print-redundant className="text-lg font-semibold">{t('تفصيل حركات الملكية — إيضاح 5','Equity movement analysis — note 5')}</h2><div className="overflow-x-auto"><table data-r02-statement={t('تفصيل حركات الملكية — إيضاح 5','Equity movement analysis — note 5')} className="w-full text-sm"><thead><tr><th className={cellStyle}>{t('الحركة','Movement')}</th><th className={amountStyle}>{currentLabel}</th><th className={amountStyle}>{comparativeLabel}</th></tr></thead><tbody>{movementKinds.map(kind=><tr key={kind}><th className={`${cellStyle} text-start font-normal`}>{movementNames[kind]}</th><td className={amountStyle}>{money(movementAmount(data.current,kind))}</td><td className={amountStyle}>{money(movementAmount(data.comparison,kind))}</td></tr>)}</tbody></table></div></section>
          <section className="space-y-2"><h2 data-print-redundant className="text-lg font-semibold">{disclosuresTitle}</h2>
            <table data-r02-statement={disclosuresTitle} className="w-full text-sm"><thead><tr><th className={`${cellStyle} text-start`}>{t('الإيضاح','Note')}</th><th className={`${cellStyle} text-start`}>{currentLabel}</th><th className={`${cellStyle} text-start`}>{comparativeLabel}</th></tr></thead><tbody>{noteRows.map(note=><tr data-r02-note key={note.id}><th id={`r02-note-${note.id}`} className={`${cellStyle} text-start`}>{note.id} · {isAr?note.ar:note.en}</th>{[note.current,note.comparison].map((record,index)=><td key={index} className={cellStyle}><p>{noteStatus(record.status)}</p><p>{record.text}</p><p>{t('المرجع','Evidence')}: {record.reference}</p></td>)}</tr>)}</tbody></table>


          </section>
          </div>
        </>}
      </ReadRecovery>
    </section>
  </div>;
}
