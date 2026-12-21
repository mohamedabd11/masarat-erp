-- Bind $1 to one authorized agency. Read-only aggregate snapshot only.
-- A cleared receipt, an old pending receipt or an expired cache TTL does
-- not authorize removal. Bytes exclude indexes, page and TOAST overhead.
WITH scope AS (
  SELECT id FROM agencies WHERE id = $1::text AND btrim($1::text) <> ''
), revisions AS (
  SELECT count(*) FILTER (WHERE starts_with(c.counter_type, 'delivery:shared:')) AS shared_groups,
    coalesce(sum(c.current_value) FILTER (WHERE starts_with(c.counter_type, 'delivery:shared:')), 0) AS advances,
    count(*) FILTER (WHERE starts_with(c.counter_type, 'delivery:v1:')) AS personal_counters,
    coalesce(sum(pg_column_size(c)), 0) AS counter_bytes
  FROM agency_counters c JOIN scope s ON c.agency_id = s.id
  WHERE starts_with(c.counter_type, 'delivery:shared:') OR starts_with(c.counter_type, 'delivery:v1:')
), receipts AS (
  SELECT count(*) FILTER (WHERE k.result IS NOT NULL) AS pending_receipts,
    count(*) FILTER (WHERE k.result IS NOT NULL AND k.created_at < now() - interval '24 hours') AS pending_over_day,
    count(*) FILTER (WHERE k.result IS NULL) AS cleared_receipts,
    coalesce(sum(pg_column_size(k)), 0) AS receipt_bytes
  FROM idempotency_keys k JOIN scope s ON k.agency_id = s.id
  WHERE starts_with(k.id, 'delivery:v1:') AND k.status = 'complete'
), financial AS (
  SELECT count(*) AS completed_keys,
    count(*) FILTER (WHERE k.expires_at < now()) AS past_cache_ttl,
    coalesce(sum(pg_column_size(k)), 0) AS key_bytes
  FROM idempotency_keys k JOIN scope s ON k.agency_id = s.id
  WHERE k.status = 'complete' AND EXISTS (
    SELECT 1 FROM unnest(ARRAY['processPayment','processRefund','directInvoice','createInvoice','supplierPayment']) op
    WHERE starts_with(k.id, s.id || '_' || op || '_')
  )
)
SELECT * FROM revisions CROSS JOIN receipts CROSS JOIN financial;
