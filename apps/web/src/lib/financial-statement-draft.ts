import { classifyFinancialLines as classify, financialIncomePresentation } from './financial-income-presentation';
import { and, eq, lte, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { chartOfAccounts, journalEntries } from './schema';
import { emptyFinancialReview, frameworkIssues, type FinancialReview, type FinancialReviewSnapshot, EQUITY_MOVEMENTS } from './financial-review-model';
import { readFinancialReview } from './financial-review-store';
import { readEquityReviewEntries, readFinancialNonCashEntries, suggestedClassification, type EquityReviewEntry } from './financial-review-details';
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
export function financialStatementPeriod(period: ReportPeriod, ledger: Ledger, cashLedger: Ledger, profit: Profit, review: FinancialReview = emptyFinancialReview(), equityEntries: EquityReviewEntry[] = []) {
  const position = balanceSheetFromLedger(ledger, period.to);
  const subtype = new Map(ledger.rows.map(row => [row.code, review.classes[row.code] ?? row.subType]));
  // Use declared classifications. An account code alone supplies no maturity or cost policy.
  const assetGroups = classify(position.assets, positionGroups.asset, subtype, 'asset_unclassified');
  const liabilityGroups = classify(position.liabilities, positionGroups.liability, subtype, 'liability_unclassified');
  const incomePresentation=financialIncomePresentation(profit,subtype);

  const cashFlow = cashFlowFromLedger(cashLedger, period);
  const settledCash = ledger.rows.filter(row => row.type === 'asset' && (row.code === '1100' || row.code === '1110'));
  const cashOpening = sum(settledCash.map(row => row.openDebit - row.openCredit));
  const cashClosing = sum(settledCash.map(row => row.balance));
  const cashDifference = sum([cashClosing, -cashOpening, -cashFlow.netCashChange, -cashFlow.exchangeRateEffect]);

  const bridge = equityMovement(ledger.rows);
  const closingPostings = new Map(ledger.rows.map(row => [row.code, row.closingNetCredit]));
  const closingIncome = sum(ledger.rows.filter(row => row.type === 'revenue' || row.type === 'expense')
    .map(row => row.closingNetCredit ?? 0));
  const classifiedEntries = equityEntries.filter(entry => review.equityEntries[entry.id]);
  const equityRows = bridge.rows.map(row => {
    const unclosed = row.code === 'unclosed-result';
    const closingTransfer = unclosed ? closingIncome : closingPostings.get(row.code) ?? 0;
    const periodResult = unclosed ? exactAmount(row.movement - closingTransfer) : 0;
    const movements=Object.fromEntries(EQUITY_MOVEMENTS.map(kind=>[kind,sum(classifiedEntries.filter(entry=>entry.code===row.code&&review.equityEntries[entry.id]!.kind===kind).map(entry=>entry.amount))])) as Record<typeof EQUITY_MOVEMENTS[number],number>;
    return { ...row, ...movements, closingTransfer, periodResult, pendingClassification: sum([row.movement, -closingTransfer, -periodResult, ...Object.values(movements).map(n=>-n)]) };
  });
  const resultDifference = exactAmount(equityRows.find(row => row.code === 'unclosed-result')!.periodResult - profit.netIncome);
  return {
    period,
    position: { assetGroups, liabilityGroups, equityRows: position.equity, totalAssets: position.totalAssets,
      totalLiabilities: position.totalLiabilities, totalEquity: position.totalEquity,
      totalLiabilitiesAndEquity: position.totalLiabilitiesAndEquity, balanced: position.balanced, classificationPending: [...assetGroups,...liabilityGroups].some(group=>group.key.endsWith('_unclassified')&&group.entries.some(entry=>entry.balance!==0)),
      difference: exactAmount(position.totalAssets - position.totalLiabilitiesAndEquity) },
    income: { ...incomePresentation, totalRevenue: profit.totalRevenue,totalExpenses: profit.totalExpenses, netIncome: profit.netIncome },
    cash: { ...cashFlow, opening: cashOpening, closing: cashClosing, ledgerDifference: cashDifference,
      isReconciled: cashFlow.isReconciled && cashDifference === 0 },
    equity: { rows: equityRows, totals: { ...bridge.totals,
      ...Object.fromEntries(EQUITY_MOVEMENTS.map(kind=>[kind,sum(equityRows.map(row=>row[kind]))])) as Record<typeof EQUITY_MOVEMENTS[number],number>,
      closingTransfer: sum(equityRows.map(row => row.closingTransfer)),
      periodResult: sum(equityRows.map(row => row.periodResult)),
      pendingClassification: sum(equityRows.map(row => row.pendingClassification)),
    }, difference: bridge.difference, resultDifference,
    classificationPending: equityEntries.length ? equityEntries.some(entry=>!review.equityEntries[entry.id]) : ledger.rows.some(row => row.type === 'equity' && row.nonClosingActivity) },
    otherComprehensiveIncome: review.oci==='applicable' && classifiedEntries.some(entry=>review.equityEntries[entry.id]!.kind==='oci') ? sum(classifiedEntries.filter(entry=>review.equityEntries[entry.id]!.kind==='oci').map(entry=>entry.amount)) : null,
    reviewIssues: frameworkIssues(review,period.from),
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
  oci: 'unassessed' | 'not_applicable' | 'applicable';
  reviews?: { current: FinancialReviewSnapshot; comparison: FinancialReviewSnapshot };
  reviewCatalogue?: {code:string;nameAr:string;nameEn:string|null;type:string;subType:string|null;suggested:string|null}[];
  nonCashEntries?:{current:Awaited<ReturnType<typeof readFinancialNonCashEntries>>;comparison:Awaited<ReturnType<typeof readFinancialNonCashEntries>>};
  equityReviewEntries?: {current:EquityReviewEntry[];comparison:EquityReviewEntry[]};
}

export async function financialStatementDraft(tx: Tx, agencyId: string, period: ReportPeriod,
  comparisonPeriod: ReportPeriod): Promise<FinancialStatementDraft> {
  const [history] = await tx.select({ first: sql<string | null>`min(${journalEntries.date})` }).from(journalEntries)
    .where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true),
      lte(journalEntries.date, period.to)));
  const first = history?.first ?? null;
  async function read(range: ReportPeriod, review:FinancialReview, entries:EquityReviewEntry[]) {
    // Without dated postings through the cutoff, an undated opening balance
    // cannot establish a historical snapshot.
    if (!first || first > range.to) return null;
    const ledger = await readStatementLedger(tx, agencyId, range.to, range.from, false, true);
    const cash = await readStatementLedger(tx, agencyId, range.to, range.from, true);
    const income = await getProfitAndLoss(tx, agencyId, range);
    return financialStatementPeriod(range, ledger, cash, income, review, entries);
  }
  const currentReview=await readFinancialReview(tx,agencyId,period), comparisonReview=await readFinancialReview(tx,agencyId,comparisonPeriod);
  const currentEntries=await readEquityReviewEntries(tx,agencyId,period),comparisonEntries=await readEquityReviewEntries(tx,agencyId,comparisonPeriod);
  const catalogue=await tx.select({code:chartOfAccounts.code,nameAr:chartOfAccounts.nameAr,nameEn:chartOfAccounts.nameEn,type:chartOfAccounts.type,subType:chartOfAccounts.subType}).from(chartOfAccounts).where(eq(chartOfAccounts.agencyId,agencyId)).orderBy(chartOfAccounts.code);
  const current = await read(period,currentReview.review,currentEntries);
  const comparison = await read(comparisonPeriod,comparisonReview.review,comparisonEntries);
  return { status: 'draft', currency: 'SAR', period, comparisonPeriod, current, comparison, firstPostedDate: first,
    accountingReview: 'required', oci: currentReview.review.oci,
    reviews:{current:currentReview,comparison:comparisonReview},reviewCatalogue:catalogue.map(a=>({...a,suggested:suggestedClassification(a.code,a.type)})),
    nonCashEntries:{current:await readFinancialNonCashEntries(tx,agencyId,period),comparison:await readFinancialNonCashEntries(tx,agencyId,comparisonPeriod)},
    equityReviewEntries:{current:currentEntries,comparison:comparisonEntries} };
}
