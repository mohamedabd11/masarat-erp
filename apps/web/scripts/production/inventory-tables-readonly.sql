-- Run ONLY against the explicitly selected future production target, using an
-- administrative audit connection. Never infer emptiness from RLS-filtered rows.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL row_security = off;
SELECT t.table_name AS table,
       ((xpath('/table/row/rows/text()', query_to_xml(
         format('SELECT count(*) AS rows FROM public.%I', t.table_name),
         false, false, '')))[1]::text)::bigint AS rows,
       EXISTS (SELECT 1 FROM information_schema.columns c
               WHERE c.table_schema='public' AND c.table_name=t.table_name
                 AND c.column_name='agency_id') AS tenant_owned,
       c.relrowsecurity AND c.relforcerowsecurity AS forced_rls
FROM information_schema.tables t
JOIN pg_namespace n ON n.nspname=t.table_schema
JOIN pg_class c ON c.relnamespace=n.oid AND c.relname=t.table_name
WHERE t.table_schema='public' AND t.table_type='BASE TABLE'
ORDER BY t.table_name;
-- Must be empty: do not overlook copied data in another schema or an FDW.
SELECT n.nspname AS schema_name, c.relname AS relation_name, c.relkind
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg_%'
  AND c.relkind IN ('r','p','m','f','v')
  AND NOT (n.nspname='public' AND c.relkind IN ('r','p'))
  AND NOT (n.nspname='drizzle' AND c.relname='__drizzle_migrations');
SELECT count(*) AS foreign_server_count FROM pg_foreign_server;
COMMIT;
