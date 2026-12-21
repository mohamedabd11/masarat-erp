CREATE TABLE "zatca_developer_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"agency_id" text NOT NULL,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"original_id" text,
	"vat_number" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "zatca_profiles" (
	"agency_id" text NOT NULL,
	"environment" text NOT NULL,
	"status" text DEFAULT 'not_started' NOT NULL,
	"vat_number" text,
	"credentials" jsonb,
	"operation" text,
	"operation_since" timestamp with time zone,
	"invoice_counter" bigint DEFAULT 0 NOT NULL,
	"last_invoice_hash" text,
	"onboarded_at" timestamp with time zone,
	"certificate_expiry" timestamp with time zone,
	"error_message" text,
	CONSTRAINT "zatca_profiles_agency_id_environment_pk" PRIMARY KEY("agency_id","environment"),
	CONSTRAINT "zatca_profiles_environment_ck" CHECK ("zatca_profiles"."environment" in ('developer', 'simulation', 'production'))
);
--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "zatca_environment" text;--> statement-breakpoint
ALTER TABLE "zatca_developer_documents" ADD CONSTRAINT "zatca_developer_documents_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zatca_profiles" ADD CONSTRAINT "zatca_profiles_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "zatca_developer_documents_agency_idx" ON "zatca_developer_documents" USING btree ("agency_id","created_at");
--> statement-breakpoint
-- The previous version kept one slot per agency. Carry it into its recorded environment only.
INSERT INTO zatca_profiles (
  agency_id, environment, status, vat_number, credentials, invoice_counter, last_invoice_hash,
  onboarded_at, certificate_expiry
)
SELECT id, zatca_environment,
  CASE WHEN zatca_onboarding_status = 'pending_otp' THEN 'error' ELSE zatca_onboarding_status END,
  vat_number,
  CASE WHEN zatca_private_key IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object(
    'privateKey', zatca_private_key, 'certificate', zatca_certificate_pem,
    'complianceToken', zatca_compliance_csid, 'complianceSecret', zatca_compliance_secret,
    'requestId', zatca_compliance_request_id, 'finalToken', zatca_production_csid, 'finalSecret', zatca_production_secret
  )) ELSE NULL END,
  zatca_invoice_counter, zatca_last_invoice_hash, zatca_onboarded_at, zatca_certificate_expiry
FROM agencies WHERE zatca_environment IN ('simulation', 'production')
  AND (zatca_onboarding_status <> 'not_started' OR zatca_invoice_counter > 0 OR zatca_private_key IS NOT NULL);
--> statement-breakpoint
CREATE POLICY agency_isolation ON zatca_profiles
  USING (agency_id = NULLIF(current_setting('app.current_agency_id', true), ''))
  WITH CHECK (agency_id = NULLIF(current_setting('app.current_agency_id', true), ''));
--> statement-breakpoint
ALTER TABLE zatca_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE zatca_profiles FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_isolation ON zatca_developer_documents
  USING (agency_id = NULLIF(current_setting('app.current_agency_id', true), ''))
  WITH CHECK (agency_id = NULLIF(current_setting('app.current_agency_id', true), ''));
--> statement-breakpoint
ALTER TABLE zatca_developer_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE zatca_developer_documents FORCE ROW LEVEL SECURITY;
