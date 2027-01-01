// Generated migration 0016, with idempotent guards for the existing boot-migration workflow.
// Presentation metadata only. Both policies are needed: restrictive context wins even
// if an older deployment installs a permissive, unbound-read policy.
export const FINANCIAL_REVIEW_MIGRATIONS = `CREATE TABLE IF NOT EXISTS "financial_statement_reviews" (
	"agency_id" text NOT NULL,
	"period_from" text NOT NULL,
	"period_to" text NOT NULL,
	"revision" integer NOT NULL,
	"review" jsonb NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "financial_statement_reviews_agency_id_period_from_period_to_pk" PRIMARY KEY("agency_id","period_from","period_to")
);
--> statement-breakpoint
ALTER TABLE "financial_statement_reviews" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $review$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.financial_statement_reviews'::regclass AND conname='financial_statement_reviews_agency_id_agencies_id_fk') THEN ALTER TABLE "financial_statement_reviews" ADD CONSTRAINT "financial_statement_reviews_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action; END IF; END $review$;
--> statement-breakpoint
DO $review$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.financial_statement_reviews'::regclass AND polname='financial_review_agency_isolation') THEN CREATE POLICY "financial_review_agency_isolation" ON "financial_statement_reviews" AS PERMISSIVE FOR ALL TO public USING ("financial_statement_reviews"."agency_id" = nullif(current_setting('app.current_agency_id', true), '')) WITH CHECK ("financial_statement_reviews"."agency_id" = nullif(current_setting('app.current_agency_id', true), '')); END IF; END $review$;
--> statement-breakpoint
DO $review$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid='public.financial_statement_reviews'::regclass AND polname='financial_review_context_required') THEN CREATE POLICY "financial_review_context_required" ON "financial_statement_reviews" AS RESTRICTIVE FOR ALL TO public USING ("financial_statement_reviews"."agency_id" = nullif(current_setting('app.current_agency_id', true), '')) WITH CHECK ("financial_statement_reviews"."agency_id" = nullif(current_setting('app.current_agency_id', true), '')); END IF; END $review$;
--> statement-breakpoint
ALTER TABLE "financial_statement_reviews" FORCE ROW LEVEL SECURITY;
`.split('--> statement-breakpoint').map(statement=>statement.trim()).filter(Boolean);
