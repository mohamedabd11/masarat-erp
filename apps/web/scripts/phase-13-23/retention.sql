-- Aggregate inspection only. Bind $1 to one agency using an authorized,
-- read-only, repeatable-read connection. No key, identity or digest is returned.
-- A match is evidence of consistency, never an instruction to delete.
WITH scope AS (
  SELECT id FROM agencies WHERE id = $1::text AND btrim($1::text) <> ''
), keys AS (
  SELECT k.status, k.expires_at, k.result,
    encode(sha256(convert_to('[' || to_json(s.id)::text || ',"processRefund",' ||
      to_json(substr(k.id, length(s.id || '_processRefund_') + 1))::text || ']', 'UTF8')), 'hex') AS digest
  FROM scope s JOIN idempotency_keys k ON k.agency_id = s.id
  WHERE starts_with(k.id, s.id || '_processRefund_')
), notes AS (
  SELECT i.id, i.invoice_number, i.refund_key_digest, i.refund_body_digest,
    i.refund_key_digest ~ '^[0-9a-f]{64}$' AND i.refund_body_digest ~ '^[0-9a-f]{64}$' AS paired,
    j.id IS NOT NULL AND i.status <> 'cancelled' AND original.id IS NOT NULL AS linked
  FROM scope s JOIN invoices i ON i.agency_id = s.id
  LEFT JOIN invoices original ON original.agency_id=s.id AND original.id=i.original_invoice_id
    AND original.type IN ('380','388')
  LEFT JOIN journal_entries j ON j.agency_id=s.id AND j.id=i.journal_entry_id
    AND j.source='receipt' AND j.source_id=i.id AND j.is_posted
  WHERE i.type='381' AND (j.id IS NOT NULL OR i.refund_key_digest IS NOT NULL OR i.refund_body_digest IS NOT NULL)
), evidence AS (
  SELECT k.status,k.expires_at,
    n.linked AND n.paired AND n.refund_key_digest=k.digest
    AND n.refund_body_digest=k.result->>'hash'
    AND n.invoice_number=k.result->>'creditNoteNumber' AS verified
  FROM keys k LEFT JOIN notes n ON n.id=k.result->>'creditNoteId'
), cancelled AS (
  SELECT i.recognition_retry_at IS NOT NULL AS marker, k.id IS NOT NULL AS first_store,
    c.counter_type IS NOT NULL AS second_store
  FROM scope s JOIN invoices i ON i.agency_id=s.id AND i.status='cancelled'
  LEFT JOIN idempotency_keys k ON k.agency_id=s.id AND k.id='job:recognize-revenue:'||i.id AND k.status='failed'
  LEFT JOIN agency_counters c ON c.agency_id=s.id AND c.counter_type='job:revenue-retry-ms:'||i.id
)
SELECT
  (SELECT count(*)::int FROM evidence WHERE status='complete' AND verified) AS matching_refund_keys,
  (SELECT count(*)::int FROM evidence WHERE status='complete' AND verified IS NOT TRUE) AS review_refund_keys,
  (SELECT count(*)::int FROM evidence WHERE status='complete' AND verified IS NOT TRUE
    AND expires_at <= (now() AT TIME ZONE 'UTC')) AS expired_review_keys,
  (SELECT count(*)::int FROM evidence WHERE status<>'complete') AS incomplete_keys,
  (SELECT count(*)::int FROM notes WHERE (paired AND linked) IS NOT TRUE) AS review_notes,
  (SELECT count(*)::int FROM notes n WHERE paired AND linked AND NOT EXISTS
    (SELECT FROM keys k WHERE k.digest=n.refund_key_digest)) AS fingerprinted_without_key,
  (SELECT count(*)::int FROM cancelled WHERE first_store OR second_store OR marker) AS cancelled_invoices,
  (SELECT count(*)::int FROM cancelled WHERE first_store) AS retry_rows,
  (SELECT count(*)::int FROM cancelled WHERE second_store) AS retry_counters,
  (SELECT count(*)::int FROM cancelled WHERE marker) AS retry_timestamps
FROM scope;
