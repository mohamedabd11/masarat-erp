ALTER TABLE "invoices" ADD COLUMN "buyer_address" jsonb;
--> statement-breakpoint
INSERT INTO audit_log (id, agency_id, user_id, action, resource, resource_id, after, metadata, created_at)
SELECT 'history-invoice-' || i.id, i.agency_id, i.created_by, 'create', 'invoice', i.id,
       jsonb_build_object('invoiceNumber', i.invoice_number, 'totalHalalas', i.total_halalas),
       jsonb_build_object('provenance', 'invoice_record'), i.created_at
FROM invoices i
WHERE i.type IN ('380', '388') AND nullif(i.created_by, '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM audit_log a WHERE a.agency_id = i.agency_id AND a.resource_id = i.id
      AND a.resource = 'invoice' AND a.action = 'create'
  )
ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint
INSERT INTO audit_log (id, agency_id, user_id, action, resource, resource_id, after, metadata, created_at)
SELECT 'history-group-' || g.id, g.agency_id, g.created_by, 'create', 'group_trip', g.id,
       jsonb_build_object('nameAr', g.name), jsonb_build_object('provenance', 'group_trip_record'), g.created_at
FROM group_trips g
WHERE nullif(g.created_by, '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM audit_log a WHERE a.agency_id = g.agency_id AND a.resource_id = g.id
      AND a.resource = 'group_trip' AND a.action = 'create'
  )
ON CONFLICT (id) DO NOTHING;
