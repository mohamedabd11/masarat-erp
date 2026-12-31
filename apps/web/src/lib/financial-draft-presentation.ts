import type { FinancialStatementDraft, FinancialStatementPeriod } from './financial-statement-draft';

const groupNames: Record<string, readonly [string, string]> = {
  current_asset: ['الأصول المتداولة', 'Current assets'], non_current_asset: ['الأصول غير المتداولة', 'Non-current assets'],
  asset_unclassified: ['أصول تحتاج تصنيفًا', 'Assets pending classification'],
  current_liability: ['الالتزامات المتداولة', 'Current liabilities'], non_current_liability: ['الالتزامات غير المتداولة', 'Non-current liabilities'],
  liability_unclassified: ['التزامات تحتاج تصنيفًا', 'Liabilities pending classification'],
  operating_revenue: ['الإيرادات التشغيلية', 'Operating revenue'], other_revenue: ['الإيرادات الأخرى', 'Other revenue'],
  revenue_unclassified: ['إيرادات تحتاج تصنيفًا', 'Revenue pending classification'],
  cost_of_sales: ['تكلفة المبيعات والخدمات', 'Cost of sales and services'], operating_expense: ['المصروفات التشغيلية', 'Operating expenses'],
  other_expense: ['المصروفات الأخرى', 'Other expenses'], expense_unclassified: ['مصروفات تحتاج تصنيفًا', 'Expenses pending classification'],
};

type Line = { code: string; nameAr: string; nameEn: string | null; balance: number; synthetic?: boolean };
type Group = { key: string; entries: Line[]; total: number };
type ComparedRow = { key: string; label: string; current: number | null; comparative: number | null; emphasis?: boolean; note?: string; group?: boolean };
export type DraftComparison = { key: string; title: string; rows: ComparedRow[] };

export function financialDraftComparisons(draft: FinancialStatementDraft, isAr: boolean): DraftComparison[] {
  const current = draft.current, comparison = draft.comparison;
  const lang = (ar: string, en: string) => isAr ? ar : en;
  const amount = (key: string, label: string, read: (period: FinancialStatementPeriod) => number | null): ComparedRow => ({
    key, label, current: current ? read(current) : null, comparative: comparison ? read(comparison) : null, emphasis: true,
  });
  function lines(group: string, now: Line[], prior: Line[]): ComparedRow[] {
    const identity = (line: Line) => line.synthetic ? 'unclosed-result' : line.code;
    const currentByCode = new Map(now.map(line => [identity(line), line]));
    const priorByCode = new Map(prior.map(line => [identity(line), line]));
    return [...new Set([...currentByCode.keys(), ...priorByCode.keys()])].sort().map(code => {
      const line = currentByCode.get(code) ?? priorByCode.get(code)!;
      const name = isAr ? line.nameAr : line.nameEn || line.nameAr;
      return { key: `${group}/${code}`, label: line.synthetic ? name : `${line.code} · ${name}`,
        current: current ? currentByCode.get(code)?.balance ?? 0 : null,
        comparative: comparison ? priorByCode.get(code)?.balance ?? 0 : null };
    });
  }
  function groups(now: Group[], prior: Group[]) {
    const currentByKey = new Map(now.map(group => [group.key, group]));
    const priorByKey = new Map(prior.map(group => [group.key, group]));
    return [...new Set([...currentByKey.keys(), ...priorByKey.keys()])].flatMap(key => {
      const a = currentByKey.get(key), b = priorByKey.get(key);
      if (!a?.entries.length && !b?.entries.length && key.endsWith('_unclassified')) return [];
      const names = groupNames[key]!;
      const pending = (statement: FinancialStatementPeriod | null) => {
        if (!statement) return false;
        if (key === 'cost_of_sales') return statement.income.classificationPending;
        const family = key.endsWith('_asset') ? statement.position.assetGroups : key.endsWith('_liability') ? statement.position.liabilityGroups : [];
        return family.some(group => group.key.endsWith('_unclassified') && group.entries.some(entry => entry.balance !== 0));
      };
      const currentPending = pending(current), comparisonPending = pending(comparison);
      return [{ key, label: lang(...names)+(currentPending||comparisonPending?lang(' — التصنيف المتاح فقط',' — classified portion only'):''),
        current: currentPending&&!a?.entries.length?null:a?.total ?? null, comparative: comparisonPending&&!b?.entries.length?null:b?.total ?? null,
        emphasis: true, group: true, note: key.includes('asset')||key.includes('liability')?'4':'2' },
        ...lines(key, a?.entries ?? [], b?.entries ?? [])];
    });
  }
  function cashDetails(kind:'operating'|'investing'|'financing'|'unclassified'):ComparedRow[]{
    const list=(item:FinancialStatementPeriod|null)=>{if(!item)return [];if(kind==='operating')return (item.cash.operating.adjustments??[]).map(line=>({key:kind+'/'+line.code,label:isAr?line.labelAr:line.labelEn,amount:line.amount}));return (kind==='unclassified'?item.cash.unclassified??[]:item.cash[kind].lines??[]).map(line=>({key:kind+'/'+line.code,label:line.code+' · '+(isAr?line.nameAr:line.nameEn),amount:line.amount}))};
    const now=list(current),prior=list(comparison),a=new Map(now.map(x=>[x.key,x])),b=new Map(prior.map(x=>[x.key,x]));
    return [...new Set([...a.keys(),...b.keys()])].map(key=>({key,label:(a.get(key)??b.get(key))!.label,current:current?a.get(key)?.amount??0:null,comparative:comparison?b.get(key)?.amount??0:null,note:'3'}));
  }
  const sections:DraftComparison[] = [
    { key: 'position', title: lang('قائمة المركز المالي — مسودة', 'Statement of financial position — draft'), rows: [
      ...groups(current?.position.assetGroups ?? [], comparison?.position.assetGroups ?? []),
      amount('assets', lang('إجمالي الأصول', 'Total assets'), item => item.position.totalAssets),
      ...groups(current?.position.liabilityGroups ?? [], comparison?.position.liabilityGroups ?? []),
      amount('liabilities', lang('إجمالي الالتزامات', 'Total liabilities'), item => item.position.totalLiabilities),
      ...lines('equity', current?.position.equityRows ?? [], comparison?.position.equityRows ?? []),
      amount('equity', lang('إجمالي حقوق الملكية', 'Total equity'), item => item.position.totalEquity),
      amount('liabilities-and-equity', lang('إجمالي الالتزامات وحقوق الملكية', 'Total liabilities and equity'), item => item.position.totalLiabilitiesAndEquity),
      amount('position-difference', lang('فرق معادلة المركز المالي', 'Financial position difference'), item => item.position.difference),
    ] },
    { key: 'profit', title: lang('قائمة الدخل — مسودة', 'Income statement — draft'), rows: [
      ...groups(current?.income.revenueGroups ?? [], comparison?.income.revenueGroups ?? []),
      amount('revenue', lang('إجمالي الإيرادات', 'Total revenue'), item => item.income.totalRevenue),
      ...groups(current?.income.expenseGroups ?? [], comparison?.income.expenseGroups ?? []),
      amount('gross', lang('مجمل الربح', 'Gross profit'), item => item.income.grossProfit),
      amount('expenses', lang('إجمالي المصروفات', 'Total expenses'), item => item.income.totalExpenses),
      amount('profit', lang('صافي الربح أو الخسارة', 'Net profit or loss'), item => item.income.netIncome),
      amount('operational-reference', lang('مرجع العرض التشغيلي: إجمالي الإيراد ناقص حساب 5000', 'Operating view reference: total revenue less account 5000'),item=>item.income.operationalReferenceGrossProfit??null),
      amount('gross-basis-difference',lang('فرق أساس مجمل الربح المصنف عن المرجع التشغيلي','Classified gross profit less operating reference'),item=>item.income.grossProfit==null?null:item.income.operationalReferenceGrossProfit==null?null:item.income.grossProfit-item.income.operationalReferenceGrossProfit),
    ] },
    { key: 'cash', title: lang('قائمة التدفقات النقدية — مسودة', 'Statement of cash flows — draft'), rows: [
      amount('opening', lang('النقد والبنك أول المدة', 'Cash and bank at start'), item => item.cash.opening),
      amount('cash-profit',lang('نتيجة الفترة ضمن احتساب التدفق','Result included in cash-flow calculation'),item=>item.cash.operating.netIncome??item.income.netIncome),
      ...cashDetails('operating'),
      amount('operating', lang('صافي التدفقات التشغيلية', 'Net operating cash flows'), item => item.cash.operating.total),
      ...cashDetails('investing'),
      amount('investing', lang('صافي التدفقات الاستثمارية', 'Net investing cash flows'), item => item.cash.investing.total),
      ...cashDetails('financing'),
      amount('financing', lang('صافي التدفقات التمويلية', 'Net financing cash flows'), item => item.cash.financing.total),
      amount('net', lang('صافي التدفقات', 'Net cash flows'), item => item.cash.netCashChange),
      amount('exchange', lang('أثر أسعار الصرف', 'Exchange rate effect'), item => item.cash.exchangeRateEffect),
      amount('closing', lang('النقد والبنك آخر المدة', 'Cash and bank at end'), item => item.cash.closing),
      ...cashDetails('unclassified'),
      amount('cash-difference', lang('فرق الرصيد الختامي عن التدفقات المصنفة', 'Closing balance difference from classified flows'), item => item.cash.ledgerDifference),
      ...((current?.cash.unclassified?.length || comparison?.cash.unclassified?.length) ? [
        amount('unclassified-net', lang('صافي التسويات غير المصنفة', 'Net unclassified adjustments'), item => item.cash.unclassifiedNet),
        amount('unexplained-cash-difference', lang('فرق المطابقة بعد التسويات غير المصنفة', 'Remaining difference after unclassified adjustments'), item => item.cash.unexplainedDifference),
      ] : []),
    ] },
  ];
  const ncCurrent=draft.nonCashEntries?.current??[],ncPrior=draft.nonCashEntries?.comparison??[],a=new Map(ncCurrent.map(e=>[e.id,e])),b=new Map(ncPrior.map(e=>[e.id,e]));
  if(a.size||b.size)sections.push({key:'noncash',title:lang('إيضاح 3 — قيود استثمار وتمويل وملكية غير نقدية للمراجعة','Note 3 — non-cash investing, financing and equity journals for review'),rows:[...new Set([...a.keys(),...b.keys()])].map(id=>{const e=a.get(id)??b.get(id)!;return {key:id,label:`${e.date} · ${e.number} · ${lang('إجمالي القيد غير النقدي، لا يضاف للتدفقات','Non-cash journal total, not added to cash flows')}`,current:current?a.get(id)?.amount??0:null,comparative:comparison?b.get(id)?.amount??0:null,note:'3'}})});
  if(current?.otherComprehensiveIncome!=null||comparison?.otherComprehensiveIncome!=null)sections.push({key:'oci',title:lang('الدخل الشامل الآخر — بحسب الانطباق الموثق','Other comprehensive income — documented applicability'),rows:[amount('oci',lang('الدخل الشامل الآخر المسجل','Recorded other comprehensive income'),item=>item.otherComprehensiveIncome),amount('comprehensive',lang('إجمالي الدخل الشامل','Total comprehensive income'),item=>item.otherComprehensiveIncome==null?null:item.income.netIncome+item.otherComprehensiveIncome)]});
  return sections.map(section=>({...section,rows:section.rows.map(row=>({...row,note:row.note??(section.key==='position'?'4':section.key==='profit'?'2':section.key==='cash'?'3':'5')}))}));
}
