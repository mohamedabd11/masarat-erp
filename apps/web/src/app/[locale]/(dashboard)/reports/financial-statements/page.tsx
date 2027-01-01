'use client';
import { financialEquityComparisons } from '@/lib/financial-equity-presentation';

import Link from 'next/link';
import { useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { useCallback, useEffect, useState } from 'react';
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
  const {user}=useAuth();
  if (isLoading) return <AppLoadingState locale={locale}/>;
  if (!reportSubject || !canAccess('reports')) {
    return <Card><p role="alert">{isAr ? 'التقارير المالية غير متاحة لهذا الحساب.' : 'Financial reports are unavailable for this account.'}</p></Card>;
  }
  return <Draft key={reportSubject} subject={reportSubject} canArchive={['owner','admin'].includes(user?.claims?.role??'')} locale={locale} agencyName={reportAgencyName(reportAgencyNames, isAr)} />;
}

function Draft({ locale, agencyName, subject, canArchive }: { locale: string; agencyName: string; subject:string; canArchive:boolean }) {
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
  const savedData = read.data;
  const data = unapplied ? null : savedData;
  const [currentDirty,setCurrentDirty]=useState(false),[comparisonDirty,setComparisonDirty]=useState(false);
  const onCurrentDirty=useCallback((dirty:boolean)=>setCurrentDirty(dirty),[]);
  const onComparisonDirty=useCallback((dirty:boolean)=>setComparisonDirty(dirty),[]);
  const dirty = currentDirty || comparisonDirty;
  const ready = !!data?.current && !read.error && !read.refreshing && !dirty;
  const { downloadCSV, printReport } = useReportOutput('standard', isAr, `financial-statements?${query}&locale=${locale}&current=${data?.reviews?.current.revision}&comparison=${data?.reviews?.comparison.revision}`, ready);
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
    t('عملة العرض الريال السعودي. تحتاج الافتتاحيات غير المؤرخة إلى أساس تاريخي مسنود قبل إظهار الأرقام.', 'Presentation currency is SAR. Undated opening balances require an evidenced historical basis before amounts can be shown.'),
    t('تعتمد تصنيفات العرض على مراجعة الفترة المحفوظة. يظهر الجزء المصنف، ويبقى مجمل الربح غير متاح عند نقص التصنيف.', 'Presentation classes follow the saved period review. Classified amounts are identified, and gross profit stays unavailable while classification is incomplete.'),
    t('أرصدة النقد من حسابي الصندوق والبنك في الأستاذ. يلزم اعتماد نطاق معادلات النقد والنقد المقيد وأموال العملاء، ومعالجة المعاملات المختلطة وغير النقدية.', 'Cash balances come from cash and bank ledger accounts. Review the scope of cash equivalents, restricted cash, customer funds, and mixed or non-cash transactions.'),
    t('تحتاج معاملات الملاك والتوزيعات وتصنيف الاحتياطيات إلى مستندات. تعرِض المصفوفة الإقفالات والنتيجة كما تظهر في الأستاذ.', 'Owner transactions, distributions and reserve classifications require supporting records. The matrix shows closing entries and profit or loss as recorded in the ledger.'),
    t('إطار العمل المستهدف هو IFRS للمنشآت الصغيرة والمتوسطة المعتمد في السعودية. يلزم حسم الأهلية والإصدار المنطبق، وتقييم انطباق الدخل الشامل الآخر، واعتماد سياسات الإيراد للأصيل والوكيل والاستمرارية والأطراف ذات العلاقة.', 'The target framework is the Saudi-endorsed IFRS for SMEs. Confirm eligibility and the applicable edition, assess whether other comprehensive income applies, and review principal versus agent revenue, going concern, and related parties.'),
  ];
  const unavailable = (key: 'current' | 'comparison') => data?.availability?.[key] === 'undated_opening'
    ? t('توجد أرصدة افتتاحية غير مؤرخة. يلزم توثيق أساس الفترة قبل إظهار الأرقام.', 'Undated opening balances require an evidenced period basis before amounts can be shown.')
    : t('لا توجد قيود مرحلة حتى تاريخ القطع.', 'No posted journals through the cutoff.');
  const scopes = [[currentLabel, 'current', data?.current], [comparativeLabel, 'comparison', data?.comparison]] as const;
  const warnings: { text: string; scopes: string[] }[] = [];
  function warn(label: string, text: string) {
    const existing = warnings.find(item => item.text === text);
    if (existing) existing.scopes.push(label);
    else warnings.push({ text, scopes: [label] });
  }
  const details: string[] = [];
  if (data?.firstPostedDate) details.push(`${t('أقدم قيد مرحّل','Earliest posted journal')}: ${data.firstPostedDate}`);
  for (const [label, key, statement] of scopes) {
    if (!statement) { warn(label, unavailable(key)); continue; }
    if (!statement.cash.isReconciled) warn(label,t('التدفقات تحتاج مطابقة أو تصنيفًا.','Cash flows require reconciliation or classification.'));
    if (!statement.position.balanced) warn(label,t('المركز المالي غير متوازن.','Financial position is out of balance.'));
    if (statement.equity.classificationPending) warn(label,t('حركات ملكية تحتاج تصنيفًا.','Equity entries require classification.'));
    if (statement.equity.resultDifference !== 0) warn(label,`${t('فرق نتيجة الملكية عن الدخل','Equity result differs from income')}: ${money(statement.equity.resultDifference)}`);
    if (statement.reviewIssues?.length) warn(label,t('الإطار والإيضاحات والانطباق تحتاج مراجعة.','Framework, disclosures and applicability need review.'));
    if (statement.position.classificationPending) warn(label,t('المتداول وغير المتداول يعرضان الجزء المصنف فقط.','Current/non-current amounts show only the classified portion.'));
    if (statement.income.classificationPending) warn(label,t('تصنيف الإيراد أو التكلفة غير مكتمل؛ يبقى فرق مرجع الحساب 5000 ظاهرًا.','Revenue or cost classification is incomplete. The account 5000 reference remains visible.'));
    if (statement.cash.mixedFinancingCount) warn(label,`${t('قيود استثمار وتمويل مختلطة تحتاج مراجعة','Mixed investing/financing entries require review')}: ${statement.cash.mixedFinancingCount}`);
    const saved = data?.reviews?.[key];
    if (saved?.historical) details.push(`${label} · ${t('إصدار النسخة التاريخية ومرجعها','Historical snapshot revision and evidence')}: ${saved.historical.revision} · ${saved.historical.basis.approvalReference} · ${saved.historical.basis.ledgerReference} · ${saved.historical.basis.classificationReference}`);
    if (saved?.review.framework.endorsementReference) details.push(`${label} · IFRS for SMEs ${saved.review.framework.edition} · ${saved.review.framework.endorsementReference}`);
  }
  const compactWarnings = warnings.map(({ text, scopes: labels }) => `${labels.length === 2 ? t('الفترتان','Both periods') : labels[0]} · ${text}`);
  const missingNotes = t('الشرطة تعني أن نص الإيضاح ومرجعه غير متاحين.', 'A dash indicates unavailable disclosure text and evidence.');
  const noteStatus=(status:string)=>status==='draft'?t('مسودة','Draft'):status==='reviewed'?t('مراجع بمستند','Reviewed with evidence'):t('غير منطبق بمراجعة','Not applicable per review');
  const noteRows=FINANCIAL_NOTES.map(note=>{
    const render=(key:'current'|'comparison')=>{const record=data?.reviews?.[key]?.review.notes[note.id];
      return {status:record?.status??'draft',text:record?(isAr?record.ar||record.en:record.en||record.ar):'',reference:record?.reference??''}};
    return {...note,current:render('current'),comparison:render('comparison')};
  });
  const transitionRows = scopes.flatMap(([label,key]) => {
    const entry=data?.reviews?.[key]?.review.transition;
    if(!entry)return [];
    const method=entry.method==='first_time'?t('التطبيق لأول مرة','First-time adoption'):t('الانتقال من إصدار سابق','Transition from a previous edition');
    return [[label,method,entry.firstReportingFrom,entry.comparativeFrom],
      [t('مرجع الاعتماد السعودي','Saudi endorsement evidence'),entry.endorsementReference],
      [t('مرجع معالجة الانتقال','Transition method evidence'),entry.methodEvidence],
      [t('معالجة المقارنة','Comparative treatment'),entry.comparisonTreatment],
      [t('عقد السفر المفتوح','Open travel contract'),entry.openContractReference,entry.openContractTreatment],
      [t('مرجع المراجعة المحاسبية','Accounting review evidence'),entry.reviewReference]];
  });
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

  const movementRows=financialEquityComparisons(data?.current,data?.comparison,isAr);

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
      [],[t('تفصيل حركات الملكية — إيضاح 5','Equity movement analysis — note 5')],...movementRows.map(row=>[csvLabel(row.label),csvAmount(row.current),csvAmount(row.comparative)]),
      [], [disclosuresTitle], [missingNotes], ...noteRows.flatMap(note=>[[note.id,isAr?note.ar:note.en],...[['current',note.current],['comparison',note.comparison]].map(([key,value])=>{const v=value as typeof note.current;return [key==='current'?currentLabel:comparativeLabel,noteStatus(v.status),csvLabel(v.text),csvLabel(v.reference)]})]), ...[...compactWarnings,...details,...disclosures].map(item => [csvLabel(item)]), ...transitionRows.map(row=>row.map(csvLabel))], `financial-statements-draft-${applied.from}-${applied.to}.csv`);
  }

  const cellStyle = 'border-b border-surface-border px-3 py-2';
  const amountStyle = `${cellStyle} text-right tabular-nums whitespace-nowrap`;
  const dateFields = [
    ['from', t('بداية الفترة', 'Period start')], ['to', t('نهاية الفترة', 'Period end')],
    ['compareFrom', t('بداية المقارنة', 'Comparative start')], ['compareTo', t('نهاية المقارنة', 'Comparative end')],
  ] as const;
  return <div data-report-output className="space-y-5">
    <Link className="text-sm text-brand-700 print:hidden" href={`/${locale}/reports`}>{t('العودة إلى التقارير', 'Back to reports')}</Link>
    <form className="flex flex-wrap items-end gap-3 print:hidden" onSubmit={event => { event.preventDefault(); if (!dirty && !issue && !compareIssue && !overlap) { if (unapplied) {setApplied(input);saveDraftLocation(subject,input,input)} else read.retry(); } }}>
      {dateFields.map(([key, label]) => <label key={key} className="grid gap-1 text-sm">{label}
        <input className="min-w-0 max-w-full rounded-lg border border-surface-border bg-surface-card px-2 py-1" type="date" lang={locale} dir="ltr" required
          value={input[key]} onChange={event => setInput({ ...input, [key]: event.target.value })} />
      </label>)}
      <button type="button" disabled={!!issue} className="rounded-lg border border-surface-border px-3 py-2 text-sm" onClick={() => setInput({ ...input, compareFrom: previousReportYear(input.from), compareTo: previousReportYear(input.to) })}>{t('الفترة نفسها من السنة السابقة', 'Same period in prior year')}</button>
      <button type="submit" disabled={dirty || !!issue || !!compareIssue || overlap} className="rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{t('عرض المسودة', 'View draft')}</button>
    </form>
    <ReportRangeFeedback from={input.from} to={input.to} isAr={isAr} unapplied={unapplied} />
    {compareIssue && <ReportRangeFeedback from={input.compareFrom} to={input.compareTo} isAr={isAr} />}
    {overlap && <p role="alert">{t('يجب أن تنتهي المقارنة قبل بداية الفترة الحالية.', 'The comparative period must end before the current period starts.')}</p>}
    <div className="flex flex-wrap gap-3 print:hidden">
      <button disabled={!ready} onClick={exportDraft} className="rounded-lg border border-surface-border px-3 py-2 text-sm disabled:opacity-50">{t('تصدير CSV', 'Export CSV')}</button>
      <button disabled={!ready} onClick={() => printReport()} className="rounded-lg border border-surface-border px-3 py-2 text-sm disabled:opacity-50">{t('طباعة المسودة', 'Print draft')}</button>
    </div>
    {dirty&&<p role="status" className="print:hidden text-sm font-medium">{t('تعديلات غير محفوظة. احفظ المراجعة أو ألغِ التعديلات لإتاحة الطباعة والتصدير.','Unsaved review edits. Save or discard them to print and export.')}</p>}
    {savedData?.reviews&&<div data-document-controls className="space-y-3 print:hidden">{(['current','comparison'] as const).map(key=><FinancialReviewPanel key={`${key}:${key==='current'?applied.from:applied.compareFrom}:${key==='current'?applied.to:applied.compareTo}:${savedData.reviews![key].revision}`} snapshot={savedData.reviews![key]} period={key==='current'?{from:applied.from,to:applied.to}:{from:applied.compareFrom,to:applied.compareTo}} catalogue={savedData.reviewCatalogue??[]} entries={savedData.equityReviewEntries?.[key]??[]} isAr={isAr} canArchive={canArchive} onSaved={read.retry} onDirty={key==='current'?onCurrentDirty:onComparisonDirty}/>)}</div>}
    <section role="tabpanel" aria-label={title} className="space-y-5">
      <header className="space-y-1 text-center" data-print-redundant data-financial-report-header data-report-lines={JSON.stringify(reportLines)}>
        {agencyName && <p className="font-semibold"><bdi>{agencyName}</bdi></p>}
        <h1 className="text-2xl font-bold">{title}</h1>
        {reportLines.map(line => <p key={line} className="text-sm text-content-secondary"><bdi>{line}</bdi></p>)}
      </header>
      <p className="font-semibold">{description}</p>
      <ReadRecovery retained={!!data} error={read.error} pending={read.refreshing} retry={read.retry} isAr={isAr}>
        {!unapplied && read.loading && <p role="status">{t('جارٍ إعداد مسودة القوائم…', 'Loading the draft statements…')}</p>}
        {data && !data.current && <p role="note">{currentLabel} · {unavailable('current')}</p>}
        {data?.current && <>
          <details data-r02-warnings className="min-w-0 space-y-1 text-sm [overflow-wrap:anywhere]">
            <summary className="cursor-pointer font-semibold">{t('مسودة · حالة المقارنة والتصنيف','Draft · comparison and classification status')}
              {' · '}{data.comparison?t('المقارنة متاحة','Comparison available'):t('المقارنة غير متاحة','Comparison unavailable')}</summary>
            {compactWarnings.length>0&&<ul className="list-disc space-y-1 ps-5">{compactWarnings.map(warning=><li key={warning}>{warning}</li>)}</ul>}
            <ul className="space-y-1 ps-5">{details.map(item=><li key={item}>{item}</li>)}</ul>
          </details>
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
          <section className="space-y-2"><h2 data-print-redundant className="text-lg font-semibold">{t('تفصيل حركات الملكية — إيضاح 5','Equity movement analysis — note 5')}</h2><div className="overflow-x-auto"><table data-r02-statement={t('تفصيل حركات الملكية — إيضاح 5','Equity movement analysis — note 5')} className="w-full text-sm"><thead><tr><th className={cellStyle}>{t('الحركة','Movement')}</th><th className={amountStyle}>{currentLabel}</th><th className={amountStyle}>{comparativeLabel}</th></tr></thead><tbody>{movementRows.map(row=><tr key={row.key} data-r02-keep-next={row.emphasis||undefined}><th className={`${cellStyle} text-start ${row.emphasis?'font-semibold':'font-normal'}`}>{row.label}</th><td className={amountStyle}>{money(row.current)}</td><td className={amountStyle}>{money(row.comparative)}</td></tr>)}</tbody></table></div></section>
          <section className="space-y-2"><h2 data-print-redundant className="text-lg font-semibold">{disclosuresTitle}</h2>
            <table data-r02-statement={disclosuresTitle} className="w-full text-sm"><thead><tr><th className={`${cellStyle} text-start`}>{t('الإيضاح','Note')}</th><th className={`${cellStyle} text-start`}>{currentLabel}</th><th className={`${cellStyle} text-start`}>{comparativeLabel}</th></tr><tr><th colSpan={3} className="px-3 py-1 text-start text-xs font-normal">{missingNotes}</th></tr></thead><tbody>{noteRows.map(note=><tr data-r02-note key={note.id}><th id={`r02-note-${note.id}`} className={`${cellStyle} text-start`}>{note.id} · {isAr?note.ar:note.en}</th>{[note.current,note.comparison].map((record,index)=><td key={index} className={`${cellStyle} [overflow-wrap:anywhere]`}><p>{noteStatus(record.status)}{!record.text&&!record.reference&&' · —'}</p>{record.text&&<p>{record.text}</p>}{record.reference&&<p>{t('المرجع','Evidence')}: <bdi>{record.reference}</bdi></p>}</td>)}</tr>)}</tbody></table>


          </section>
          </div>
          {transitionRows.length>0&&<section className="min-w-0 space-y-1 [overflow-wrap:anywhere]"><h2 className="font-semibold">{t('سجل الانتقال','Transition record')}</h2>
            {transitionRows.map((row,index)=><p className="text-sm" key={index}>{row.map((item,i)=><bdi key={i}>{i>0?' · ':''}{item}</bdi>)}</p>)}
          </section>}
        </>}
      </ReadRecovery>
    </section>
  </div>;
}
