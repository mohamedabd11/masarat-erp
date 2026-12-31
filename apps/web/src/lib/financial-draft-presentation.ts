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
type ComparedRow = { key: string; label: string; current: number | null; comparative: number | null; emphasis?: boolean };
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
      return [{ key, label: lang(...names), current: a?.total ?? null, comparative: b?.total ?? null, emphasis: true },
        ...lines(key, a?.entries ?? [], b?.entries ?? [])];
    });
  }
  return [
    { key: 'position', title: lang('المركز المالي', 'Financial position'), rows: [
      ...groups(current?.position.assetGroups ?? [], comparison?.position.assetGroups ?? []),
      amount('assets', lang('إجمالي الأصول', 'Total assets'), item => item.position.totalAssets),
      ...groups(current?.position.liabilityGroups ?? [], comparison?.position.liabilityGroups ?? []),
      amount('liabilities', lang('إجمالي الالتزامات', 'Total liabilities'), item => item.position.totalLiabilities),
      ...lines('equity', current?.position.equityRows ?? [], comparison?.position.equityRows ?? []),
      amount('equity', lang('إجمالي حقوق الملكية', 'Total equity'), item => item.position.totalEquity),
      amount('liabilities-and-equity', lang('إجمالي الالتزامات وحقوق الملكية', 'Total liabilities and equity'), item => item.position.totalLiabilitiesAndEquity),
      amount('position-difference', lang('فرق معادلة المركز المالي', 'Financial position difference'), item => item.position.difference),
    ] },
    { key: 'profit', title: lang('الربح أو الخسارة', 'Profit or loss'), rows: [
      ...groups(current?.income.revenueGroups ?? [], comparison?.income.revenueGroups ?? []),
      amount('revenue', lang('إجمالي الإيرادات', 'Total revenue'), item => item.income.totalRevenue),
      ...groups(current?.income.expenseGroups ?? [], comparison?.income.expenseGroups ?? []),
      amount('gross', lang('مجمل الربح', 'Gross profit'), item => item.income.grossProfit),
      amount('expenses', lang('إجمالي المصروفات', 'Total expenses'), item => item.income.totalExpenses),
      amount('profit', lang('صافي الربح أو الخسارة', 'Net profit or loss'), item => item.income.netIncome),
    ] },
    { key: 'cash', title: lang('التدفقات النقدية', 'Cash flows'), rows: [
      amount('opening', lang('النقد والبنك أول المدة', 'Cash and bank at start'), item => item.cash.opening),
      amount('operating', lang('صافي التدفقات التشغيلية', 'Net operating cash flows'), item => item.cash.operating.total),
      amount('investing', lang('صافي التدفقات الاستثمارية', 'Net investing cash flows'), item => item.cash.investing.total),
      amount('financing', lang('صافي التدفقات التمويلية', 'Net financing cash flows'), item => item.cash.financing.total),
      amount('net', lang('صافي التدفقات', 'Net cash flows'), item => item.cash.netCashChange),
      amount('exchange', lang('أثر أسعار الصرف', 'Exchange rate effect'), item => item.cash.exchangeRateEffect),
      amount('closing', lang('النقد والبنك آخر المدة', 'Cash and bank at end'), item => item.cash.closing),
      amount('cash-difference', lang('فرق المطابقة مع الرصيد الختامي', 'Closing balance reconciliation difference'), item => item.cash.ledgerDifference),
    ] },
  ];
}
