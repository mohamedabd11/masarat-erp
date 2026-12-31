import { sql } from 'drizzle-orm';
import { pgTable, text, integer, jsonb, timestamp, primaryKey, pgPolicy } from 'drizzle-orm/pg-core';
import { agencies } from './agencies';
import type { FinancialReview } from '../financial-review-model';

// Period-specific presentation metadata only; no posting, chart or financial amount mutation.
export const financialReviews = pgTable('financial_statement_reviews', {
  agencyId: text('agency_id').notNull().references(() => agencies.id, { onDelete: 'cascade' }),
  from: text('period_from').notNull(), to: text('period_to').notNull(),
  revision: integer('revision').notNull(), review: jsonb('review').$type<FinancialReview & { historicalStatement?: unknown }>().notNull(),
  updatedBy: text('updated_by').notNull(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.agencyId, t.from, t.to] }),
  pgPolicy('financial_review_agency_isolation', { for: 'all', to: 'public',
    using: sql`${t.agencyId} = nullif(current_setting('app.current_agency_id', true), '')`,
    withCheck: sql`${t.agencyId} = nullif(current_setting('app.current_agency_id', true), '')` }),
  pgPolicy('financial_review_context_required', { as: 'restrictive', for: 'all', to: 'public',
    using: sql`${t.agencyId} = nullif(current_setting('app.current_agency_id', true), '')`,
    withCheck: sql`${t.agencyId} = nullif(current_setting('app.current_agency_id', true), '')` }),
]).enableRLS();
