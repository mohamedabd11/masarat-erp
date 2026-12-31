'use client';

import type { FinancialReview, HistoricalBasis } from '@/lib/financial-review-model';

type Translate = (ar: string, en: string) => string;
const field = 'w-full min-w-0 rounded border border-surface-border bg-surface-card px-2 py-1 text-sm text-content-primary';
const transitionFields = [
  ['firstReportingFrom', 'بداية أول فترة تقرير', 'First reporting period start', 'date'],
  ['comparativeFrom', 'بداية المقارنة المرتبطة', 'Related comparative period start', 'date'],
  ['endorsementReference', 'مرجع الاعتماد السعودي وقرار المنشأة', 'Saudi endorsement and entity decision', 'text'],
  ['comparisonTreatment', 'معالجة مقارنة 2026 والأرصدة الانتقالية', 'Treatment of the 2026 comparative and transition balances', 'text'],
  ['openContractReference', 'مرجع عقد السفر المفتوح عند الانتقال أو تحقق عدم وجوده', 'Open travel contract reference or documented absence', 'text'],
  ['openContractTreatment', 'معالجة العقد والأصيل أو الوكيل والمقدمات والاسترداد', 'Open contract treatment, principal or agent, advances and refunds', 'text'],
  ['reviewReference', 'مرجع قرار المراجع المحاسبي', 'Accounting reviewer decision reference', 'text'],
] as const;

export function FinancialTransitionFields({ t, value, onChange }: {
  t: Translate; value: FinancialReview['transition']; onChange: (value: FinancialReview['transition']) => void;
}) {
  return <fieldset className="min-w-0 space-y-3">
    <legend className="font-semibold">{t('سجل الانتقال والمعالجة المقارنة', 'Transition and comparative treatment record')}</legend>
    <p className="text-sm">{t('اربط القرار بنسخة المعيار المعتمدة محليًا والفترة والعقود. سجّل المقارنة التي سترافق أول قوائم بعد الانتقال.',
      'Tie the decision to the locally endorsed edition, reporting period and contracts. Record the comparative that will accompany the first statements after transition.')}</p>
    <label className="grid gap-1">{t('نوع الانتقال', 'Transition route')}
      <select className={field} value={value?.method ?? ''} onChange={event => {
        const method = event.target.value as 'edition_change' | 'first_time' | '';
        if (!method) return onChange(undefined);
        const initial = { firstReportingFrom: '', comparativeFrom: '', endorsementReference: '', methodEvidence: '', comparisonTreatment: '',
          openContractReference: '', openContractTreatment: '', reviewReference: '' };
        onChange({ ...(value ?? initial), method, methodEvidence: '' });
      }}>
        <option value="">{t('قيد التحديد', 'Undetermined')}</option>
        <option value="edition_change">{t('الانتقال من إصدار سابق للمعيار', 'Transition from a previous edition')}</option>
        <option value="first_time">{t('التطبيق لأول مرة', 'First-time adoption')}</option>
      </select>
    </label>
    {value&&<label className="grid gap-1">{value.method==='first_time'
      ?t('مرجع قائمة المركز المالي الافتتاحية والتسويات أو الإعفاءات المطبقة','Opening statement and reconciliation or exemption reference')
      :t('مرجع تغييرات الإصدار وسياسة إعادة العرض أو التيسيرات المطبقة','Edition changes and restatement policy or relief reference')}
      <textarea className={field} maxLength={4000} value={value.methodEvidence} onChange={e=>onChange({...value,methodEvidence:e.target.value})}/>
    </label>}
    {value && transitionFields.map(([key, ar, en, type]) => <label key={key} className="grid gap-1">
      {t(ar, en)}{type === 'date' ? <input className={field} type="date" dir="ltr" value={value[key]}
        onChange={e => onChange({ ...value, [key]: e.target.value })} /> : <textarea className={field} maxLength={4000} value={value[key]}
        onChange={e => onChange({ ...value, [key]: e.target.value })} />}
    </label>)}
  </fieldset>;
}

export function HistoricalBasisFields({ t, basis, onChange }: { t: Translate; basis: HistoricalBasis; onChange: (value: HistoricalBasis) => void }) {
  return <div className="grid min-w-0 gap-3">
    <label className="grid gap-1">{t('أساس الأرصدة التاريخية', 'Historical balance basis')}
      <select className={field} value={basis.method} onChange={event => {
        const { ledgerReference, classificationReference, approvalReference } = basis;
        onChange(event.target.value === 'posted_only'
          ? { method: 'posted_only', ledgerReference, classificationReference, approvalReference }
          : { method: 'dated_chart_opening', effectiveOn: '', ledgerReference, classificationReference, approvalReference });
      }}>
        <option value="posted_only">{t('القيود المرحلة تغطي التاريخ المطلوب', 'Posted journals cover the historical period')}</option>
        <option value="dated_chart_opening">{t('افتتاح الدليل مؤرخ بمستند', 'Documented chart opening effective date')}</option>
      </select>
    </label>
    {basis.method === 'dated_chart_opening' && <label className="grid gap-1">{t('تاريخ سريان الافتتاح', 'Opening balances effective date')}
      <input type="date" dir="ltr" className={field} value={basis.effectiveOn} onChange={e => onChange({ ...basis, effectiveOn: e.target.value })} />
    </label>}
    {([
      ['ledgerReference', 'مرجع اكتمال الأستاذ والأرصدة الافتتاحية', 'Ledger coverage and opening balance evidence'],
      ['classificationReference', 'مرجع التصنيفات السارية في الفترة', 'Evidence for classifications effective in the period'],
      ['approvalReference', 'مرجع اعتماد حفظ النسخة أو إعادة العرض', 'Evidence approving the snapshot or restatement'],
    ] as const).map(([key, ar, en]) => <label className="grid gap-1" key={key}>{t(ar, en)}
      <textarea className={field} maxLength={4000} value={basis[key]} onChange={e => onChange({ ...basis, [key]: e.target.value })} />
    </label>)}
  </div>;
}
