ALTER TABLE "exchange_rates" ADD COLUMN IF NOT EXISTS "buy_rate" integer;--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD COLUMN IF NOT EXISTS "sell_rate" integer;--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD COLUMN IF NOT EXISTS "name_ar" text;--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD COLUMN IF NOT EXISTS "name_en" text;--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD COLUMN IF NOT EXISTS "symbol" text;--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD COLUMN IF NOT EXISTS "is_active" boolean DEFAULT true NOT NULL;
