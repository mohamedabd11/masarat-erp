// Read-only managed Auth inventory. Does not create users, keys, apps or deployments.
const assert = require('node:assert/strict');
const { initializeApp, cert, deleteApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const expected = 'masarat-erp-production';
let app;
(async () => {
  assert(!process.env.FIREBASE_AUTH_EMULATOR_HOST, 'A managed identity check cannot use an emulator');
  assert.equal(process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID, expected, 'Client project must be the independent target');
  assert(process.env.FIREBASE_SERVICE_ACCOUNT_JSON, 'Independent Firebase server credential is required');
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  assert.equal(account.project_id, expected, 'Preview or foreign server credentials are forbidden');
  assert.equal(account.type, 'service_account');
  assert(typeof account.client_email === 'string' && account.client_email.endsWith('@' + expected + '.iam.gserviceaccount.com'));
  app = initializeApp({ credential: cert(account), projectId: expected }, 'independent-production-inventory');
  // A new production identity project must be empty before owner bootstrap.
  // A nonempty first page is a failure, never an excuse to delete/import users.
  const page = await getAuth(app).listUsers(1000);
  assert.equal(page.users.length, 0, 'Production identity target is not empty');
  assert(!page.pageToken, 'Identity inventory is incomplete');
  console.log(JSON.stringify({
    event: 'clean_firebase_inventory', capturedAt: new Date().toISOString(),
    adminProjectId: expected, publicProjectId: expected, authUsers: 0,
    unfilteredUserEnumeration: true, emulator: false, readOnly: true,
    status: 'PASS_EMPTY_IDENTITY_INVENTORY_ONLY',
    fullSdkConfigurationVerified: false, crossProjectTokenProof: 'NOT_RUN',
  }));
})().catch(error => {
  // Never echo credentials, API responses, user records or raw SDK errors.
  console.error(JSON.stringify({ event: 'clean_firebase_inventory_blocked', errorType: error.name }));
  process.exitCode = 1;
}).finally(async () => { if (app) await deleteApp(app); });
