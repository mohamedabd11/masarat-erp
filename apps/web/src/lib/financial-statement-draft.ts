import { classifyFinancialLines as classify, financialIncomePresentation } from './financial-income-presentation';
import { and, eq, lt, lte, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { chartOfAccounts, journalEntries } from './schema';
import { emptyFinancialReview, frameworkIssues, type FinancialReview, type FinancialReviewSnapshot, type HistoricalBasis, EQUITY_MOVEMENTS } from './financial-review-model';
import { readFinancialReviewRecord } from './financial-review-store';
import { BusinessError } from './api-auth';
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
  const subtype = new Map(ledger.rows.map(row => [row.code, row.subType]));
  // Use declared classifications. An account code alone supplies no maturity or cost policy.
  const assetGroups = classify(position.assets, positionGroups.asset, subtype, 'asset_unclassified');
  const liabilityGroups = classify(position.liabilities, positionGroups.liability, subtype, 'liability_unclassified');
  const incomePresentation=financialIncomePresentation(profit,subtype);

  const cashFlow = cashFlowFromLedger(cashLedger, period);
  const settledCash = ledger.rows.filter(row => row.type === 'asset' && (row.code === '1100' || row.code === '1110'));
  const cashOpening = sum(settledCash.map(row => row.openDebit - row.openCredit));
  const cashClosing = sum(settledCash.map(row => row.balance));
  const cashDifference = sum([cashClosing, -cashOpening, -cashFlow.netCashChange, -cashFlow.exchangeRateEffect]);
  const unclassifiedNet = sum(cashFlow.unclassified.map(row => row.amount));
  const unexplainedDifference = exactAmount(cashDifference - unclassifiedNet);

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
    cash: { ...cashFlow, opening: cashOpening, closing: cashClosing, ledgerDifference: cashDifference, unclassifiedNet, unexplainedDifference,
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
  availability?: Record<'current' | 'comparison', 'posted_draft' | 'historical_snapshot' | 'no_postings' | 'undated_opening'>;
  accountingReview: 'required';
  oci: 'unassessed' | 'not_applicable' | 'applicable';
  reviews?: { current: FinancialReviewSnapshot; comparison: FinancialReviewSnapshot };
  reviewCatalogue?: {code:string;nameAr:string;nameEn:string|null;type:string;subType:string|null;suggested:string|null}[];
  nonCashEntries?:{current:Awaited<ReturnType<typeof readFinancialNonCashEntries>>;comparison:Awaited<ReturnType<typeof readFinancialNonCashEntries>>};
  equityReviewEntries?: {current:EquityReviewEntry[];comparison:EquityReviewEntry[]};
}

async function readPeriod(tx: Tx, agencyId: string, period: ReportPeriod, review: FinancialReview, includeChartOpening: boolean) {
  const scope = { includeChartOpening, classes: review.classes };
  const ledger = await readStatementLedger(tx, agencyId, period.to, period.from, false, true, scope);
  const cash = await readStatementLedger(tx, agencyId, period.to, period.from, true, false, scope);
  const income = await getProfitAndLoss(tx, agencyId, period);
  const equityEntries = await readEquityReviewEntries(tx, agencyId, period);
  const nonCashEntries = await readFinancialNonCashEntries(tx, agencyId, period, review.classes);
  return { statement: financialStatementPeriod(period, ledger, cash, income, review, equityEntries), equityEntries, nonCashEntries };
}

export async function captureHistoricalPeriod(tx: Tx, agencyId: string, period: ReportPeriod, review: FinancialReview, basis: HistoricalBasis) {
  let includeChartOpening = false;
  if (basis.method === 'dated_chart_opening' && basis.effectiveOn <= period.to) {
    if (basis.effectiveOn > period.from) {
      throw new BusinessError('يسري افتتاح الدليل داخل الفترة. استخدم القيود المؤرخة أو نطاقًا يبدأ عند السريان.', 409);
    }
    const [prior] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(eq(journalEntries.agencyId, agencyId),
      eq(journalEntries.isPosted, true), lt(journalEntries.date, basis.effectiveOn))).limit(1);
    if (prior) throw new BusinessError('توجد قيود قبل سريان افتتاح الدليل. استخدم أساسًا مؤرخًا يمنع احتساب الرصيد مرتين.', 409);
    includeChartOpening = true;
  }
  const result = await readPeriod(tx, agencyId, period, review, includeChartOpening);
  if (!result.statement.position.balanced || result.statement.equity.difference !== 0) {
    throw new BusinessError('يتطلب حفظ النسخة التاريخية مطابقة المركز المالي وحقوق الملكية.', 409);
  }
  return result;
}

export async function financialStatementDraft(tx: Tx, agencyId: string, period: ReportPeriod,
  comparisonPeriod: ReportPeriod): Promise<FinancialStatementDraft> {
  const [history] = await tx.select({ first: sql<string | null>`min(${journalEntries.date})` }).from(journalEntries)
    .where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true), lte(journalEntries.date, period.to)));
  const first = history?.first ?? null;
  const catalogue = await tx.select({ code: chartOfAccounts.code, nameAr: chartOfAccounts.nameAr, nameEn: chartOfAccounts.nameEn,
    type: chartOfAccounts.type, subType: chartOfAccounts.subType, opening: chartOfAccounts.openingBalanceHalalas })
    .from(chartOfAccounts).where(eq(chartOfAccounts.agencyId, agencyId)).orderBy(chartOfAccounts.code);
  const undatedOpening = catalogue.some(account => account.opening !== 0);
  async function read(range: ReportPeriod) {
    const { snapshot, historicalStatement } = await readFinancialReviewRecord(tx, agencyId, range);
    if (historicalStatement) return { snapshot, result: historicalStatement, availability: 'historical_snapshot' as const };
    if (undatedOpening) return { snapshot, result: null, availability: 'undated_opening' as const };
    if (!first || first > range.to) return { snapshot, result: null, availability: 'no_postings' as const };
    return { snapshot, result: await readPeriod(tx, agencyId, range, snapshot.review, false), availability: 'posted_draft' as const };
  }
  const current = await read(period), comparison = await read(comparisonPeriod);
  return { status: 'draft', currency: 'SAR', period, comparisonPeriod,
    current: current.result?.statement ?? null, comparison: comparison.result?.statement ?? null, firstPostedDate: first,
    availability: { current: current.availability, comparison: comparison.availability },
    accountingReview: 'required', oci: current.snapshot.review.oci,
    reviews: { current: current.snapshot, comparison: comparison.snapshot },
    reviewCatalogue: catalogue.map(({ code, nameAr, nameEn, type, subType }) => ({ code, nameAr, nameEn, type, subType, suggested: suggestedClassification(code, type) })),
    nonCashEntries: { current: current.result?.nonCashEntries ?? [], comparison: comparison.result?.nonCashEntries ?? [] },
    equityReviewEntries: { current: current.result?.equityEntries ?? [], comparison: comparison.result?.equityEntries ?? [] },
  };
}
