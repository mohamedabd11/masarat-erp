import { neon } from '@neondatabase/serverless';
import { getAdminDatabaseUrl } from './admin-database-url';
import { STRICT_TENANT_MIGRATION } from './strict-tenant-migration';

/** Fixed operations only; never accepts SQL, role names or relation names from a request. */
export async function tenantIsolationAudit(activate = false) {
  const adminUrl = getAdminDatabaseUrl(), runtimeUrl = process.env.DATABASE_URL;
  if (!adminUrl || !runtimeUrl) throw new Error('Separate database roles are required');
  const admin = neon(adminUrl), runtime = neon(runtimeUrl);
  const ownerAddress = new URL(adminUrl), runtimeAddress = new URL(runtimeUrl);
  if (ownerAddress.hostname.replace('-pooler','') !== runtimeAddress.hostname.replace('-pooler','') ||
      ownerAddress.pathname !== runtimeAddress.pathname || ownerAddress.username === runtimeAddress.username) {
    throw new Error('Database/role separation is invalid');
  }
  const [owner] = await admin.query('SELECT current_user AS name');
  const [role] = await runtime.query(`SELECT current_user AS name,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb,
    pg_has_role(current_user,$1,'MEMBER') AS inherits_admin FROM pg_roles WHERE rolname=current_user`, [owner.name]);
  if (!role || role.rolsuper || role.rolbypassrls || role.rolcreaterole || role.rolcreatedb || role.inherits_admin) {
    throw new Error('Runtime role is not restricted');
  }
  const [ownership] = await runtime.query(`SELECT count(*)::integer AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user)`);
  if (ownership.n !== 0) throw new Error('Runtime must not own business relations');
  if (activate) {
    const quotedRole = '"' + String(role.name).replaceAll('"','""') + '"';
    await admin.transaction([
      admin.query("SELECT pg_advisory_xact_lock(hashtext('masarat-strict-tenant-rls-v1'))"),
      admin.query(STRICT_TENANT_MIGRATION),
      admin.query(`REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM ${quotedRole}`),
      admin.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC, ${quotedRole}`),
    ]);
  }
  const relations = await runtime.query(`SELECT c.relname AS name,c.relrowsecurity AS enabled,c.relforcerowsecurity AS forced,
    row_security_active(c.oid) AS active,
    has_table_privilege(current_user,c.oid,'TRUNCATE') AS can_truncate,
    EXISTS(SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='tenant_context_required_v1' AND NOT p.polpermissive) AS restrictive
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r' AND c.relname<>'gosi_rate_periods' ORDER BY c.relname`);
  if (relations.length !== 59 || relations.some(r => !/^[a-z_]+$/.test(String(r.name)))) throw new Error('Unexpected business table inventory');
  const counts = await runtime.transaction(relations.map(r => runtime.query(`SELECT count(*)::integer AS n FROM public."${r.name}"`)), { readOnly: true, isolationLevel: 'RepeatableRead' });
  const tables = relations.map((row,index) => ({ table: row.name, enabled: row.enabled, forced: row.forced, runtimeRlsActive: row.active,
    restrictiveContext: row.restrictive, unboundRows: counts[index][0]?.n }));
  const dangerousTablePrivileges = relations.some(row => row.can_truncate);
  return {
    version: 1, capturedAt: new Date().toISOString(), activated: activate, runtimeRestricted: true,
    status: !dangerousTablePrivileges && tables.every(t => t.enabled && t.forced && t.runtimeRlsActive && t.restrictiveContext && t.unboundRows === 0) ? 'PASS' : 'FAIL',
    runtimeOwnsBusinessTables: false, runtimeCanTruncate: dangerousTablePrivileges,
    businessTables: tables.length, tables, financialWrites: false,
  };
}
