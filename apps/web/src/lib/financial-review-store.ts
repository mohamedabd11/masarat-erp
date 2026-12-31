import { and, eq } from 'drizzle-orm';
import type { Tx } from './db';
import { financialReviews } from './schema';
import { emptyFinancialReview, financialReviewSchema, type FinancialReviewSnapshot } from './financial-review-model';
import type { FinancialStatementPeriod, FinancialStatementDraft } from './financial-statement-draft';
import type { ReportPeriod } from './reports-dashboard-model';

export interface HistoricalStatementRecord {
  metadata: NonNullable<FinancialReviewSnapshot['historical']>;
  statement: FinancialStatementPeriod;
  equityEntries: NonNullable<FinancialStatementDraft['equityReviewEntries']>['current'];
  nonCashEntries: NonNullable<FinancialStatementDraft['nonCashEntries']>['current'];
}

export async function readFinancialReviewRecord(tx: Tx, agencyId: string, period: ReportPeriod) {
  const [row] = await tx.select().from(financialReviews).where(and(eq(financialReviews.agencyId, agencyId),
    eq(financialReviews.from, period.from), eq(financialReviews.to, period.to)));
  const { historicalStatement, ...stored } = (row?.review ?? {}) as typeof financialReviews.$inferSelect['review'] & { historicalStatement?: HistoricalStatementRecord };
  const snapshot: FinancialReviewSnapshot = row ? {
    revision: row.revision, updatedBy: row.updatedBy, updatedAt: row.updatedAt.toISOString(), review: financialReviewSchema.parse(stored),
    ...(historicalStatement ? { historical: historicalStatement.metadata } : {}),
  } : { revision: 0, updatedBy: null, updatedAt: null, review: emptyFinancialReview() };
  return { snapshot, historicalStatement };
}

export async function readFinancialReview(tx: Tx, agencyId: string, period: ReportPeriod): Promise<FinancialReviewSnapshot> {
  return (await readFinancialReviewRecord(tx, agencyId, period)).snapshot;
}
