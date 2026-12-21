-- Bind $1 to ONE authorized agency. Return counts only, never repair records.
-- The categories overlap. A missing link alone does not prove an error.
WITH sales AS (
  SELECT i.id, i.journal_entry_id AS link,
    i.subtotal_halalas::numeric + i.vat_halalas <> i.total_halalas AS bad_total,
    EXISTS (SELECT 1 FROM journal_entries e
      WHERE e.agency_id=i.agency_id AND e.source='invoice' AND e.source_id=i.id
        AND e.is_posted) AS posted,
    EXISTS (SELECT 1 FROM journal_entries e
      WHERE e.agency_id=i.agency_id AND e.id=i.journal_entry_id
        AND e.source='invoice' AND e.source_id=i.id AND e.is_posted) AS matched,
    i.credited_halalas <> COALESCE((SELECT sum(n.total_halalas)
      FROM invoices n WHERE n.agency_id=i.agency_id AND n.original_invoice_id=i.id
      AND n.type='381' AND n.status<>'cancelled'),0) AS counter_gap
  FROM invoices i WHERE i.agency_id=$1 AND i.type IN ('380','388') AND i.status<>'cancelled'
)
SELECT count(*)::int AS sales,
  count(*) FILTER (WHERE link IS NULL AND posted)::int AS lost_link,
  count(*) FILTER (WHERE link IS NULL AND NOT posted)::int AS no_source,
  count(*) FILTER (WHERE link IS NOT NULL AND NOT matched)::int AS invalid_link,
  count(*) FILTER (WHERE bad_total)::int AS bad_total,
  count(*) FILTER (WHERE counter_gap)::int AS counter_gap
FROM sales;
