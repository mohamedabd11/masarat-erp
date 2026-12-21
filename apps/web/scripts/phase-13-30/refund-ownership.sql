-- Bind one authorized agency as $1. Count key rows (including aliases),
-- not cash movements. Run read-only. Never infer permission to delete.
WITH evidence AS (
  SELECT k.status, i.id AS note_id, i.created_by,
    CASE WHEN k.result ? '__delivery' THEN k.result #>> '{__delivery,actor}'
         ELSE k.result ->> '__actor' END AS recorded_actor,
    encode(sha256(convert_to('[' || to_json(k.agency_id)::text ||
      ',"processRefund",' || to_json(i.created_by)::text || ']', 'UTF8')), 'hex') AS expected_actor
  FROM idempotency_keys k
  LEFT JOIN invoices i ON i.agency_id = k.agency_id
    AND i.id = k.result ->> 'creditNoteId' AND i.type = '381'
  WHERE k.agency_id = $1::text AND btrim($1::text) <> ''
    AND starts_with(k.id, k.agency_id || '_processRefund_')
), classified AS (
  SELECT CASE
    WHEN status <> 'complete' THEN 'incomplete'
    WHEN note_id IS NULL OR nullif(btrim(created_by), '') IS NULL
      OR (recorded_actor ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN 'unverified'
    WHEN recorded_actor <> expected_actor THEN 'mismatch'
    ELSE 'matched'
  END AS state FROM evidence
)
SELECT count(*)::int AS total,
  count(*) FILTER (WHERE state = 'matched')::int AS matched,
  count(*) FILTER (WHERE state = 'mismatch')::int AS mismatch,
  count(*) FILTER (WHERE state = 'unverified')::int AS unverified,
  count(*) FILTER (WHERE state = 'incomplete')::int AS incomplete
FROM classified;
