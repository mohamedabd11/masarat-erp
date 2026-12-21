DO $phase1322$
BEGIN
  ALTER TABLE invoices
    ADD COLUMN IF NOT EXISTS supplier_reversal_base_halalas bigint,
    ADD COLUMN IF NOT EXISTS refund_key_digest text,
    ADD COLUMN IF NOT EXISTS refund_body_digest text,
    ADD COLUMN IF NOT EXISTS recognition_retry_at timestamp;
  CREATE UNIQUE INDEX IF NOT EXISTS invoices_agency_refund_key_uq
    ON invoices (agency_id, refund_key_digest) WHERE refund_key_digest IS NOT NULL;
END
$phase1322$;
