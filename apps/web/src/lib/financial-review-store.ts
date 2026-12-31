import { and, eq } from 'drizzle-orm';
import type { Tx } from './db';
import { financialReviews } from './schema';
import { emptyFinancialReview, financialReviewSchema, type FinancialReviewSnapshot } from './financial-review-model';
import type { ReportPeriod } from './reports-dashboard-model';
export async function readFinancialReview(tx:Tx,agencyId:string,period:ReportPeriod):Promise<FinancialReviewSnapshot>{
  const [row]=await tx.select().from(financialReviews).where(and(eq(financialReviews.agencyId,agencyId),eq(financialReviews.from,period.from),eq(financialReviews.to,period.to)));
  return row?{revision:row.revision,updatedBy:row.updatedBy,updatedAt:row.updatedAt.toISOString(),review:financialReviewSchema.parse(row.review)}:
    {revision:0,updatedBy:null,updatedAt:null,review:emptyFinancialReview()};
}
