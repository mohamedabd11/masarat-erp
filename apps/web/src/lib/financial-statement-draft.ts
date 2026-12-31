import { and, eq, lte, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { journalEntries } from './schema';
import { balanceSheetFromLedger } from './balance-sheet-statement';
import { cashFlowFromLedger } from './cash-flow-statement';
import { equityMovement } from './equity-movement';
import { getProfitAndLoss } from './profit-and-loss';
import { exactAmount, readStatementLedger } from './statement-ledger';
import type { ReportPeriod } from './reports-dashboard-model';

type Ledger = Awaited<ReturnType<typeof readStatementLedger>>;
type Profit = Awaited<ReturnType<typeof getProfitAndLoss>>;
const sum = (values: number[]) => exactAmount(String(values.reduce((total, value) => total + BigInt(value), 0n)));

const positionGroups = {
  asset: ['current_asset', 'non_current_asset'], liability: ['current_liability', 'non_current_liability'],
} as const;
const incomeGroups = {
  revenue: ['operating_revenue', 'other_revenue'], expense: ['cost_of_sales', 'operating_expense', 'other_expense'],
} as const;

function classify<T extends { code: string; balance: number }>(lines: T[], catalogue: readonly string[],
  subtype: ReadonlyMap<string, string | null>, fallback: string) {
  const groups = new Map([...catalogue, fallback].map(key => [key, [] as T[]]));
  for (const line of lines) {
    const registered = subtype.get(line.code);
    (groups.get(registered ?? '') ?? groups.get(fallback)!).push(line);
  }
  return [...groups].map(([key, entries]) => ({ key, entries, total: sum(entries.map(entry => entry.balance)) }));
}

export function financialStatementPeriod(period: ReportPeriod, ledger: Ledger, cashLedger: Ledger, profit: Profit) {
  const position = balanceSheetFromLedger(ledger, period.to);
  const subtype = new Map(ledger.rows.map(row => [row.code, row.subType]));
  // Use declared classifications. An account code alone supplies no maturity or cost policy.
  const assetGroups = classify(position.assets, positionGroups.asset, subtype, 'asset_unclassified');
  const liabilityGroups = classify(position.liabilities, positionGroups.liability, subtype, 'liability_unclassified');
  const revenueGroups = classify(profit.revenue, incomeGroups.revenue, subtype, 'revenue_unclassified');
  const expenseGroups = classify(profit.expenses, incomeGroups.expense, subtype, 'expense_unclassified');
  const incomeNeedsClassification = [...revenueGroups, ...expenseGroups].some(group =>
    group.key.endsWith('_unclassified') && group.entries.some(entry => entry.balance !== 0));
  const grossProfit = incomeNeedsClassification ? null : exactAmount(
    revenueGroups[0]!.total - expenseGroups[0]!.total,
  );

  const cashFlow = cashFlowFromLedger(cashLedger, period);
  const settledCash = ledger.rows.filter(row => row.type === 'asset' && (row.code === '1100' || row.code === '1110'));
  const cashOpening = sum(settledCash.map(row => row.openDebit - row.openCredit));
  const cashClosing = sum(settledCash.map(row => row.balance));
  const cashDifference = sum([cashClosing, -cashOpening, -cashFlow.netCashChange, -cashFlow.exchangeRateEffect]);

  const bridge = equityMovement(ledger.rows);
  const closingPostings = new Map(ledger.rows.map(row => [row.code, row.closingNetCredit]));
  const closingIncome = sum(ledger.rows.filter(row => row.type === 'revenue' || row.type === 'expense')
    .map(row => row.closingNetCredit ?? 0));
  const equityRows = bridge.rows.map(row => {
    const unclosed = row.code === 'unclosed-result';
    const closingTransfer = unclosed ? closingIncome : closingPostings.get(row.code) ?? 0;
    const periodResult = unclosed ? exactAmount(row.movement - closingTransfer) : 0;
    return { ...row, closingTransfer, periodResult, pendingClassification: sum([row.movement, -closingTransfer, -periodResult]) };
  });
  const resultDifference = exactAmount(equityRows.find(row => row.code === 'unclosed-result')!.periodResult - profit.netIncome);
  return {
    period,
    position: { assetGroups, liabilityGroups, equityRows: position.equity, totalAssets: position.totalAssets,
      totalLiabilities: position.totalLiabilities, totalEquity: position.totalEquity,
      totalLiabilitiesAndEquity: position.totalLiabilitiesAndEquity, balanced: position.balanced,
      difference: exactAmount(position.totalAssets - position.totalLiabilitiesAndEquity) },
    income: { revenueGroups, expenseGroups, grossProfit, totalRevenue: profit.totalRevenue,
      totalExpenses: profit.totalExpenses, netIncome: profit.netIncome },
    cash: { ...cashFlow, opening: cashOpening, closing: cashClosing, ledgerDifference: cashDifference,
      isReconciled: cashFlow.isReconciled && cashDifference === 0 },
    equity: { rows: equityRows, totals: { ...bridge.totals,
      closingTransfer: sum(equityRows.map(row => row.closingTransfer)),
      periodResult: sum(equityRows.map(row => row.periodResult)),
      pendingClassification: sum(equityRows.map(row => row.pendingClassification)),
    }, difference: bridge.difference, resultDifference,
    classificationPending: ledger.rows.some(row => row.type === 'equity' && row.nonClosingActivity) },
  };
}

export type FinancialStatementPeriod = ReturnType<typeof financialStatementPeriod>;
export interface FinancialStatementDraft {
  status: 'draft';
  currency: 'SAR';
  period: ReportPeriod;
  comparisonPeriod: ReportPeriod;
  current: FinancialStatementPeriod | null;
  comparison: FinancialStatementPeriod | null;
  firstPostedDate: string | null;
  accountingReview: 'required';
  oci: 'unassessed';
}

export async function financialStatementDraft(tx: Tx, agencyId: string, period: ReportPeriod,
  comparisonPeriod: ReportPeriod): Promise<FinancialStatementDraft> {
  const [history] = await tx.select({ first: sql<string | null>`min(${journalEntries.date})` }).from(journalEntries)
    .where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true),
      lte(journalEntries.date, period.to)));
  const first = history?.first ?? null;
  async function read(range: ReportPeriod) {
    // Without dated postings through the cutoff, an undated opening balance
    // cannot establish a historical snapshot.
    if (!first || first > range.to) return null;
    const ledger = await readStatementLedger(tx, agencyId, range.to, range.from, false, true);
    const cash = await readStatementLedger(tx, agencyId, range.to, range.from, true);
    const income = await getProfitAndLoss(tx, agencyId, range);
    return financialStatementPeriod(range, ledger, cash, income);
  }
  const current = await read(period);
  const comparison = await read(comparisonPeriod);
  return { status: 'draft', currency: 'SAR', period, comparisonPeriod, current, comparison, firstPostedDate: first,
    accountingReview: 'required', oci: 'unassessed' };
}
