// Evidence review only: no network, database connection, mutation or deployment.
const fs = require('node:fs');
const REQUIRED_TABLES = ['agencies', 'users', 'bookings', 'invoices', 'payments', 'journal_entries', 'journal_lines', 'documents'];
const REFERENCES = new Set(['gosi_rate_periods']);
const endpoint = value => String(value ?? '').toLowerCase().split('.')[0].replace(/-pooler$/, '');
const present = value => typeof value === 'string' && value.trim().length > 0 && !/^(TODO|REPLACE|\[)/i.test(value);

function assessCleanTarget(target, observed, forbidden, now = Date.now()) {
  const issues = [];
  const reject = (code, field) => issues.push({code, field});
  if (target?.schemaVersion !== 1) reject('UNSUPPORTED_TARGET_SCHEMA', 'target.schemaVersion');
  if (target?.environment !== 'production') reject('WRONG_ENVIRONMENT', 'target.environment');
  if (target?.dataPolicy !== 'fresh-empty') reject('FRESH_TARGET_REQUIRED', 'target.dataPolicy');
  for (const key of ['copyPreviewDatabase', 'copyPreviewIdentities', 'copyPreviewObjects', 'automaticBusinessSeeds']) {
    if (target?.[key] !== false) reject('TEST_DATA_COPY_NOT_ALLOWED', 'target.' + key);
  }
  if (!/^[a-f0-9]{40}$/.test(target?.sourceCommit ?? '')) reject('SOURCE_COMMIT_REQUIRED', 'target.sourceCommit');
  const sources = Array.isArray(forbidden?.approvedSourceCommits) ? forbidden.approvedSourceCommits : [];
  if (!sources.length || !sources.every(x => /^[a-f0-9]{40}$/.test(x))) reject('SOURCE_POLICY_REQUIRED', 'forbidden.approvedSourceCommits');
  if (!sources.includes(target?.sourceCommit)) reject('SOURCE_NOT_ACCEPTED', 'target.sourceCommit');
  const ids = ['vercelProjectId', 'firebaseProjectId', 'neonProjectId', 'neonEndpointId', 'blobStoreId'];
  const shapes = {
    vercelProjectId: /^prj_[A-Za-z0-9]+$/,
    firebaseProjectId: /^[a-z][a-z0-9-]{4,62}[a-z0-9]$/,
    neonProjectId: /^[a-z0-9][a-z0-9-]{3,100}$/,
    neonEndpointId: /^ep-[a-z0-9-]+$/,
    blobStoreId: /^store_[A-Za-z0-9]+$/,
  };
  if (forbidden?.schemaVersion !== 1 || !ids.every(k => Array.isArray(forbidden?.resourceIds?.[k]) && forbidden.resourceIds[k].length > 0)) {
    reject('FORBIDDEN_RESOURCE_INVENTORY_INCOMPLETE', 'forbidden.resourceIds');
  }
  for (const key of ids) {
    const value = target?.resourceIds?.[key];
    if (!present(value)) reject('TARGET_RESOURCE_REQUIRED', 'target.resourceIds.' + key);
    else if (!shapes[key].test(value)) reject('INVALID_RESOURCE_ID', 'target.resourceIds.' + key);
    const compare = key === 'neonEndpointId' ? endpoint : value => String(value).toLowerCase();
    const blocked = Array.isArray(forbidden?.resourceIds?.[key]) ? forbidden.resourceIds[key] : [];
    if (present(value) && blocked.some(x => compare(x) === compare(value))) {
      reject('STAGING_OR_UNQUALIFIED_RESOURCE', 'target.resourceIds.' + key);
    }
  }
  if (!observed || typeof observed !== 'object') {
    reject('LIVE_RESOURCE_EVIDENCE_REQUIRED', 'observed');
  } else {
    if (observed.schemaVersion !== 1) reject('UNSUPPORTED_EVIDENCE_SCHEMA', 'observed.schemaVersion');
    const age = now - Date.parse(observed.capturedAt ?? '');
    if (!Number.isFinite(age) || age < -300000 || age > 86400000) reject('EVIDENCE_STALE_OR_UNDATED', 'observed.capturedAt');
    if (observed.environment !== 'production') reject('WRONG_OBSERVED_ENVIRONMENT', 'observed.environment');
    if (observed.sourceCommit !== target?.sourceCommit) reject('SOURCE_MISMATCH', 'observed.sourceCommit');
    for (const key of ids) {
      if (!present(observed.resourceIds?.[key]) || observed.resourceIds[key] !== target?.resourceIds?.[key]) {
        reject('RESOURCE_EVIDENCE_MISMATCH', 'observed.resourceIds.' + key);
      }
    }
    for (const provider of ['vercel', 'firebase', 'neon', 'blob']) {
      if (!present(observed.provenance?.[provider])) reject('PROVIDER_PROVENANCE_REQUIRED', 'observed.provenance.' + provider);
    }
    if (observed.firebase?.authUsers !== 0) reject('IDENTITY_TARGET_NOT_EMPTY_OR_UNVERIFIED', 'observed.firebase.authUsers');
    for (const field of ['adminProjectId', 'publicProjectId']) {
      if (observed.firebase?.[field] !== target?.resourceIds?.firebaseProjectId) reject('FIREBASE_CREDENTIAL_PROJECT_MISMATCH', 'observed.firebase.' + field);
    }
    if (observed.firebase?.unfilteredUserEnumeration !== true) reject('UNFILTERED_IDENTITY_INVENTORY_REQUIRED', 'observed.firebase.unfilteredUserEnumeration');
    if (observed.blob?.objects !== 0) reject('OBJECT_TARGET_NOT_EMPTY_OR_UNVERIFIED', 'observed.blob.objects');
    if (observed.blob?.access !== 'private') reject('PRIVATE_OBJECT_STORE_REQUIRED', 'observed.blob.access');
    if (observed.blob?.credentialStoreId !== target?.resourceIds?.blobStoreId) reject('BLOB_CREDENTIAL_STORE_MISMATCH', 'observed.blob.credentialStoreId');
    if (observed.blob?.rootEnumeration !== true) reject('ROOT_OBJECT_INVENTORY_REQUIRED', 'observed.blob.rootEnumeration');
    for (const field of ['automaticBusinessSeeds', 'importsPreviewData']) {
      if (observed.build?.[field] !== false) reject('BUILD_DATA_POLICY_UNVERIFIED', 'observed.build.' + field);
    }
    const database = observed.database ?? {};
    if (database.readOnly !== true || database.inventoryBypassesRls !== true) reject('UNFILTERED_READ_ONLY_DB_INVENTORY_REQUIRED', 'observed.database');
    if (!Array.isArray(database.unexpectedRelations) || database.unexpectedRelations.length || database.foreignServerCount !== 0) reject('UNEXPECTED_DATABASE_RELATIONS_OR_CONNECTIONS', 'observed.database');
    if (database.enumerationComplete !== true) reject('FULL_TABLE_INVENTORY_REQUIRED', 'observed.database.enumerationComplete');
    const rawTables = Array.isArray(database.tables) ? database.tables : [];
    const tables = rawTables.filter(x => x && typeof x === 'object' && present(x.table));
    if (tables.length !== rawTables.length) reject('INVALID_TABLE_EVIDENCE', 'observed.database.tables');
    if (new Set(tables.map(x => x.table)).size !== tables.length) reject('DUPLICATE_TABLE_EVIDENCE', 'observed.database.tables');
    const rawSchemaTables = Array.isArray(forbidden?.requiredPublicTables) ? forbidden.requiredPublicTables : [];
    const schemaTables = rawSchemaTables.filter(t => typeof t === 'string' && /^[a-z_][a-z0-9_]*$/.test(t));
    if (schemaTables.length !== rawSchemaTables.length || new Set(schemaTables).size !== schemaTables.length || !REQUIRED_TABLES.every(t => schemaTables.includes(t))) reject('SCHEMA_POLICY_REQUIRED', 'forbidden.requiredPublicTables');
    for (const name of schemaTables) {
      if (!tables.some(x => x.table === name)) reject('REQUIRED_TABLE_NOT_INSPECTED', 'observed.database.tables');
    }
    for (const table of tables) {
      if (!Number.isSafeInteger(table.rows) || table.rows < 0) reject('INVALID_OR_MISSING_ROW_COUNT', 'observed.database.tables');
      else if (table.rows !== 0 && !REFERENCES.has(table.table)) reject('TARGET_CONTAINS_BUSINESS_OR_UNKNOWN_DATA', 'observed.database.tables');
      const tenantRequired = table.table !== 'agencies' && REQUIRED_TABLES.includes(table.table);
      if ((tenantRequired || table.tenantOwned === true) && table.forcedRls !== true) reject('FORCED_TENANT_RLS_REQUIRED', 'observed.database.tables');
      if (REFERENCES.has(table.table) && table.tenantOwned !== false) reject('REFERENCE_TABLE_CLASSIFICATION_REQUIRED', 'observed.database.tables');
    }
    const role = database.runtimeRole ?? {};
    if (!present(role.name)) reject('RUNTIME_ROLE_REQUIRED', 'observed.database.runtimeRole.name');
    for (const flag of ['superuser', 'bypassRls', 'createDb', 'createRole', 'canCreateTables', 'ownsTables', 'privilegedMemberships']) {
      if (role[flag] !== false) reject('RESTRICTED_RUNTIME_ROLE_REQUIRED', 'observed.database.runtimeRole.' + flag);
    }
    const isolation = database.tenantIsolation ?? {};
    if (isolation.sourceCommit !== target?.sourceCommit || isolation.runtimeRole !== role.name || !present(isolation.evidenceRef)) {
      reject('TENANT_ISOLATION_EVIDENCE_REQUIRED', 'observed.database.tenantIsolation');
    }
    for (const property of ['unscopedAccessDenied', 'crossTenantReadDenied', 'crossTenantWriteDenied', 'authorizedAccessPassed']) {
      if (isolation[property] !== true) reject('TENANT_ISOLATION_BEHAVIOR_REQUIRED', 'observed.database.tenantIsolation.' + property);
    }
  }
  return {
    status: issues.length ? 'BLOCKED' : 'EVIDENCE_CHECKS_PASSED',
    deploymentAuthorized: false,
    scope: 'Evidence review for a fresh target before owner bootstrap; not a live probe or launch approval',
    checkedAt: new Date(now).toISOString(),
    issues,
  };
}
function readJson(path) {
  if (!path || fs.statSync(path).size > 4 * 1024 * 1024) throw Error('Invalid input');
  return JSON.parse(fs.readFileSync(path, 'utf8'));
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 3) throw Error('Expected target, observed and forbidden JSON files');
    const result = assessCleanTarget(readJson(args[0]), readJson(args[1]), readJson(args[2]));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    process.exitCode = result.status === 'BLOCKED' ? 2 : 0;
  } catch {
    process.stdout.write(JSON.stringify({status: 'BLOCKED', deploymentAuthorized: false, issues: [{code: 'INVALID_INPUT', field: 'inputFiles'}]}) + '\n');
    process.exitCode = 2;
  }
}
module.exports = {assessCleanTarget};
