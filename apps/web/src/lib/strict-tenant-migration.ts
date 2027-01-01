// Mirrors generated custom migration 0017. Activated separately after runtime cutover.
export const STRICT_TENANT_MIGRATION = `-- Activate only after the context-aware runtime is serving all application URLs.
-- The DDL connection must be a distinct trusted service role. No client-settable
-- flag grants global access. Restrictive policies survive an older boot's
-- permissive agency_isolation policy. Never roll back to the unbound runtime.
DO $strict$
DECLARE
  relation record;
  predicate text;
  service_role text := current_user;
BEGIN
  FOR relation IN
    SELECT t.table_name, EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema='public' AND c.table_name=t.table_name AND c.column_name='agency_id'
    ) AS has_agency
    FROM information_schema.tables t
    WHERE t.table_schema='public' AND t.table_type='BASE TABLE'
      AND t.table_name NOT IN ('gosi_rate_periods', '__drizzle_migrations')
  LOOP
    IF relation.has_agency THEN
      predicate := 'agency_id = nullif(current_setting(''app.current_agency_id'', true), '''')';
    ELSIF relation.table_name = 'agencies' THEN
      predicate := 'id = nullif(current_setting(''app.current_agency_id'', true), '''')';
    ELSIF relation.table_name = 'ticket_coupons' THEN
      predicate := 'EXISTS (SELECT 1 FROM public.tickets parent WHERE parent.id = ticket_coupons.ticket_id AND parent.agency_id = nullif(current_setting(''app.current_agency_id'', true), ''''))';
    ELSE
      RAISE EXCEPTION 'Unclassified public table: %. Add its tenant policy before activation.', relation.table_name;
    END IF;
    predicate := format('(current_user = %L OR (%s))', service_role, predicate);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation.table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', relation.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_authorized_v1 ON public.%I', relation.table_name);
    EXECUTE format('CREATE POLICY tenant_authorized_v1 ON public.%I AS PERMISSIVE FOR ALL TO public USING (%s) WITH CHECK (%s)', relation.table_name, predicate, predicate);
    EXECUTE format('DROP POLICY IF EXISTS tenant_context_required_v1 ON public.%I', relation.table_name);
    EXECUTE format('CREATE POLICY tenant_context_required_v1 ON public.%I AS RESTRICTIVE FOR ALL TO public USING (%s) WITH CHECK (%s)', relation.table_name, predicate, predicate);
    -- 0016's existing restrictive policy must also admit the trusted DDL role.
    IF relation.table_name = 'financial_statement_reviews' THEN
      EXECUTE format('ALTER POLICY financial_review_context_required ON public.financial_statement_reviews USING (%s) WITH CHECK (%s)', predicate, predicate);
    END IF;
  END LOOP;
  -- Shared statutory reference data may be read by runtime, never rewritten.
  ALTER TABLE public.gosi_rate_periods ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.gosi_rate_periods FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS gosi_reference_read ON public.gosi_rate_periods;
  CREATE POLICY gosi_reference_read ON public.gosi_rate_periods FOR SELECT TO public USING (true);
  DROP POLICY IF EXISTS gosi_reference_service_write ON public.gosi_rate_periods;
  EXECUTE format('CREATE POLICY gosi_reference_service_write ON public.gosi_rate_periods FOR ALL TO public USING (current_user = %L) WITH CHECK (current_user = %L)', service_role, service_role);
END
$strict$;
`;
