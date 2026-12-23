ALTER TABLE "payment_plan_installments" ALTER COLUMN "booking_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_plans" ALTER COLUMN "booking_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_plans_active_invoice_uq" ON "payment_plans" USING btree ("agency_id","invoice_id") WHERE "payment_plans"."status" = 'active';