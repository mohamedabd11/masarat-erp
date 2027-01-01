import {createRequire} from 'node:module';
import {describe, expect, it} from 'vitest';
const {assessCleanTarget} = createRequire(import.meta.url)('../../scripts/production/check-clean-target.cjs');
const now=Date.parse('2026-12-29T10:00:00Z');
const ids={vercelProjectId:'prj_clean123',firebaseProjectId:'clean-production',neonProjectId:'clean-production-123',neonEndpointId:'ep-clean-resource',blobStoreId:'store_clean123'};
const forbidden={schemaVersion:1,requiredPublicTables:['agencies','users','bookings','invoices','payments','journal_entries','journal_lines','documents'],approvedSourceCommits:['a'.repeat(40)],resourceIds:{vercelProjectId:['prj_preview123'],firebaseProjectId:['masarat-staging'],neonProjectId:['test-project-123'],neonEndpointId:['ep-staging-resource'],blobStoreId:['store_preview123']}};
function fixture(){
 const target={schemaVersion:1,environment:'production',dataPolicy:'fresh-empty',sourceCommit:'a'.repeat(40),copyPreviewDatabase:false,copyPreviewIdentities:false,copyPreviewObjects:false,automaticBusinessSeeds:false,resourceIds:{...ids}};
 const observed={schemaVersion:1,capturedAt:new Date(now).toISOString(),environment:'production',sourceCommit:target.sourceCommit,resourceIds:{...ids},provenance:{vercel:'Vercel API snapshot',firebase:'Firebase Admin read-only',neon:'PostgreSQL read-only',blob:'Vercel Blob read-only'},firebase:{authUsers:0,adminProjectId:ids.firebaseProjectId,publicProjectId:ids.firebaseProjectId,unfilteredUserEnumeration:true},blob:{objects:0,access:'private',credentialStoreId:ids.blobStoreId,rootEnumeration:true},build:{automaticBusinessSeeds:false,importsPreviewData:false},database:{unexpectedRelations:[],foreignServerCount:0,readOnly:true,inventoryBypassesRls:true,enumerationComplete:true,tables:['agencies','users','bookings','invoices','payments','journal_entries','journal_lines','documents'].map(table=>({table,rows:0,tenantOwned:table!=='agencies',forcedRls:table!=='agencies'})),runtimeRole:{name:'app_runtime',superuser:false,bypassRls:false,createDb:false,createRole:false,canCreateTables:false,ownsTables:false,privilegedMemberships:false}}};
 const tenantIsolation = {
   sourceCommit: target.sourceCommit,
   runtimeRole: observed.database.runtimeRole.name,
   evidenceRef: 'Synthetic release candidate isolation report',
   unscopedAccessDenied: true,
   crossTenantReadDenied: true,
   crossTenantWriteDenied: true,
   authorizedAccessPassed: true,
 };
 return {target, observed: {...observed, database: {...observed.database, tenantIsolation}}};
}
const check=(f:ReturnType<typeof fixture>)=>assessCleanTarget(f.target,f.observed,forbidden,now);
function blocked(result:{status:string;deploymentAuthorized:boolean;issues:{code:string}[]},code:string){expect(result.status).toBe('BLOCKED');expect(result.issues.some(x=>x.code===code)).toBe(true);expect(result.deploymentAuthorized).toBe(false)}
describe('offline evidence gate for a fresh production target',()=>{
 it('accepts complete fresh evidence without granting deployment authorization',()=>{const r=check(fixture());expect(r.status).toBe('EVIDENCE_CHECKS_PASSED');expect(r.deploymentAuthorized).toBe(false)});
 it.each(Object.keys(ids))('rejects known staging or unqualified %s',key=>{const f=fixture();Object.assign(f.target.resourceIds,{[key]:forbidden.resourceIds[key as keyof typeof ids][0]});blocked(check(f),'STAGING_OR_UNQUALIFIED_RESOURCE')});
 it('rejects pooled aliases of a staging endpoint',()=>{const f=fixture();f.target.resourceIds.neonEndpointId='ep-staging-resource-pooler';blocked(check(f),'STAGING_OR_UNQUALIFIED_RESOURCE')});
 it('requires observed provider evidence',()=>{const f=fixture();blocked(assessCleanTarget(f.target,null,forbidden,now),'LIVE_RESOURCE_EVIDENCE_REQUIRED')});
 it('rejects an incomplete or malformed exclusion inventory',()=>{const f=fixture();blocked(assessCleanTarget(f.target,f.observed,{schemaVersion:1,resourceIds:{firebaseProjectId:'bad'}},now),'FORBIDDEN_RESOURCE_INVENTORY_INCOMPLETE')});
 it('requires resource identifiers and a pinned source',()=>{const f=fixture();f.target.resourceIds.vercelProjectId='';f.target.sourceCommit='';blocked(check(f),'TARGET_RESOURCE_REQUIRED');blocked(check(f),'SOURCE_COMMIT_REQUIRED')});
 it('rejects malformed identifiers',()=>{const f=fixture();f.target.resourceIds.blobStoreId='arbitrary';blocked(check(f),'INVALID_RESOURCE_ID')});
 it.each(['copyPreviewDatabase','copyPreviewIdentities','copyPreviewObjects','automaticBusinessSeeds'] as const)('rejects %s',key=>{const f=fixture();Object.assign(f.target,{[key]:true});blocked(check(f),'TEST_DATA_COPY_NOT_ALLOWED')});
 it('requires a production fresh-empty policy',()=>{const f=fixture();f.target.environment='preview';f.target.dataPolicy='copy-test';blocked(check(f),'WRONG_ENVIRONMENT');blocked(check(f),'FRESH_TARGET_REQUIRED')});
 it.each(['agencies','users','bookings','invoices','payments','journal_entries','journal_lines','documents'])('rejects copied records in %s',table=>{const f=fixture();f.observed.database.tables.find(x=>x.table===table)!.rows=1;blocked(check(f),'TARGET_CONTAINS_BUSINESS_OR_UNKNOWN_DATA')});
 it('rejects populated unknown tables and invalid row counts',()=>{const f=fixture();f.observed.database.tables.push({table:'old_backup',rows:5,tenantOwned:false,forcedRls:false});blocked(check(f),'TARGET_CONTAINS_BUSINESS_OR_UNKNOWN_DATA');f.observed.database.tables[0]!.rows=-1;blocked(check(f),'INVALID_OR_MISSING_ROW_COUNT')});
 it('permits only the explicit global GOSI reference table to be populated',()=>{const f=fixture();f.observed.database.tables.push({table:'gosi_rate_periods',rows:1,tenantOwned:false,forcedRls:false});expect(check(f).status).toBe('EVIDENCE_CHECKS_PASSED');f.observed.database.tables.at(-1)!.tenantOwned=true;blocked(check(f),'REFERENCE_TABLE_CLASSIFICATION_REQUIRED')});
 it('requires complete enumeration and each business relation',()=>{const f=fixture();f.observed.database.enumerationComplete=false;f.observed.database.tables=f.observed.database.tables.filter(x=>x.table!=='users');blocked(check(f),'FULL_TABLE_INVENTORY_REQUIRED');blocked(check(f),'REQUIRED_TABLE_NOT_INSPECTED')});
 it('rejects duplicate and malformed table entries',()=>{const f=fixture();f.observed.database.tables.push(f.observed.database.tables[0]!);blocked(check(f),'DUPLICATE_TABLE_EVIDENCE');const raw=JSON.parse(JSON.stringify(f));raw.observed.database.tables.push(null);blocked(check(raw),'INVALID_TABLE_EVIDENCE')});
 it('requires forced RLS on tenant records',()=>{const f=fixture();f.observed.database.tables.find(x=>x.table==='users')!.forcedRls=false;blocked(check(f),'FORCED_TENANT_RLS_REQUIRED')});
 it.each(['unscopedAccessDenied','crossTenantReadDenied','crossTenantWriteDenied','authorizedAccessPassed'] as const)('requires positive isolation evidence for %s even with forced RLS',key=>{
  const f=fixture();
  f.observed.database.tenantIsolation[key]=false;
  blocked(check(f),'TENANT_ISOLATION_BEHAVIOR_REQUIRED');
 });
 it('ties behavior evidence to the pinned source and restricted runtime role',()=>{
  const f=fixture();
  f.observed.database.tenantIsolation.runtimeRole='different_role';
  blocked(check(f),'TENANT_ISOLATION_EVIDENCE_REQUIRED');
  f.observed.database.tenantIsolation.runtimeRole=f.observed.database.runtimeRole.name;
  f.observed.database.tenantIsolation.sourceCommit='b'.repeat(40);
  blocked(check(f),'TENANT_ISOLATION_EVIDENCE_REQUIRED');
 });
 it.each(['superuser','bypassRls','createDb','createRole','canCreateTables','ownsTables','privilegedMemberships'] as const)('rejects runtime privilege %s',flag=>{const f=fixture();Object.assign(f.observed.database.runtimeRole,{[flag]:true});blocked(check(f),'RESTRICTED_RUNTIME_ROLE_REQUIRED')});
 it('requires fresh identity and object stores',()=>{const f=fixture();f.observed.firebase.authUsers=1;f.observed.blob.objects=1;blocked(check(f),'IDENTITY_TARGET_NOT_EMPTY_OR_UNVERIFIED');blocked(check(f),'OBJECT_TARGET_NOT_EMPTY_OR_UNVERIFIED')});
 it('requires private object storage',()=>{const f=fixture();f.observed.blob.access='public';blocked(check(f),'PRIVATE_OBJECT_STORE_REQUIRED')});
 it('binds evidence to source, environment and selected resource identities',()=>{const f=fixture();f.observed.resourceIds.firebaseProjectId='other-project';f.observed.sourceCommit='b'.repeat(40);f.observed.environment='preview';blocked(check(f),'RESOURCE_EVIDENCE_MISMATCH');blocked(check(f),'SOURCE_MISMATCH');blocked(check(f),'WRONG_OBSERVED_ENVIRONMENT')});
 it.each(['2026-12-27T10:00:00Z','2026-12-30T10:00:00Z','not-a-date'])('rejects stale or invalid capture time %s',capturedAt=>{const f=fixture();f.observed.capturedAt=capturedAt;blocked(check(f),'EVIDENCE_STALE_OR_UNDATED')});
 it('requires provider provenance and verified build data policy',()=>{const f=fixture();f.observed.provenance.vercel='';Object.assign(f.observed.build,{importsPreviewData:undefined});blocked(check(f),'PROVIDER_PROVENANCE_REQUIRED');blocked(check(f),'BUILD_DATA_POLICY_UNVERIFIED')});
 it('rejects an unaccepted application source',()=>{const f=fixture();f.target.sourceCommit='b'.repeat(40);blocked(check(f),'SOURCE_NOT_ACCEPTED')});
 it('rejects unsupported target and evidence versions',()=>{const f=fixture();f.target.schemaVersion=2;f.observed.schemaVersion=2;blocked(check(f),'UNSUPPORTED_TARGET_SCHEMA');blocked(check(f),'UNSUPPORTED_EVIDENCE_SCHEMA')});
 it('rejects staging credentials concealed behind new identity or blob labels',()=>{const f=fixture();f.observed.firebase.adminProjectId='masarat-staging';f.observed.blob.credentialStoreId='store_preview123';blocked(check(f),'FIREBASE_CREDENTIAL_PROJECT_MISMATCH');blocked(check(f),'BLOB_CREDENTIAL_STORE_MISMATCH')});
 it('requires unfiltered identity/object enumeration and a DB inventory not hidden by RLS',()=>{const f=fixture();f.observed.firebase.unfilteredUserEnumeration=false;f.observed.blob.rootEnumeration=false;f.observed.database.inventoryBypassesRls=false;blocked(check(f),'UNFILTERED_IDENTITY_INVENTORY_REQUIRED');blocked(check(f),'ROOT_OBJECT_INVENTORY_REQUIRED');blocked(check(f),'UNFILTERED_READ_ONLY_DB_INVENTORY_REQUIRED')});
 it('rejects copied relations in another schema or foreign database connections',()=>{const f=fixture();Object.assign(f.observed.database,{unexpectedRelations:[{schema:'old_uat',table:'customers'}],foreignServerCount:1});blocked(check(f),'UNEXPECTED_DATABASE_RELATIONS_OR_CONNECTIONS')});
 it('rejects incomplete schema policy and checks optional-module tables declared by the policy',()=>{const f=fixture();blocked(assessCleanTarget(f.target,f.observed,{...forbidden,requiredPublicTables:[]},now),'SCHEMA_POLICY_REQUIRED');blocked(assessCleanTarget(f.target,f.observed,{...forbidden,requiredPublicTables:[...forbidden.requiredPublicTables,'employees']},now),'REQUIRED_TABLE_NOT_INSPECTED')});
 it('does not echo arbitrary strings in malformed schema-policy input',()=>{const f=fixture();const r=assessCleanTarget(f.target,f.observed,{...forbidden,requiredPublicTables:[...forbidden.requiredPublicTables,'sensitive/value/not-for-output']},now);blocked(r,'SCHEMA_POLICY_REQUIRED');expect(JSON.stringify(r)).not.toContain('sensitive/value/not-for-output')});
 it('does not echo secrets in unused input fields',()=>{const f=fixture();Object.assign(f.observed,{privateKey:'sensitive-value-not-for-output'});expect(JSON.stringify(check(f))).not.toContain('sensitive-value-not-for-output')});
});
