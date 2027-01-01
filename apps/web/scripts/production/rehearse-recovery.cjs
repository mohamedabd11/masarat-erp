// Isolated exercise. Creates two local clusters and uses the Firebase Auth emulator only.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const { drizzle } = require('drizzle-orm/node-postgres');
const { migrate } = require('drizzle-orm/node-postgres/migrator');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

const project = `demo-masarat-recovery-${randomUUID().slice(0, 6)}`;
const webRoot = path.join(__dirname, '../..');
const evidenceDir = path.join(webRoot, '../../docs/production-clean');
const fixtures = [
  { agency: 'dr-one', uid: 'dr-owner', role: 'owner', amount: 10000 },
  { agency: 'dr-two', uid: 'dr-accountant', role: 'accountant', amount: 25000 },
];
const password = randomUUID();
const checkpoint = 'dr-last-at-checkpoint';
const lateMarker = 'dr-after-checkpoint';
const email = ({ uid }) => `${uid}@example.invalid`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const cleanups = [];
let work;
let clientBin;
let serverBin;
let firebaseBin;

function run(file, args, options) {
  return execFileSync(file, args, { cwd: work, timeout: 45000, ...options });
}

async function startDatabase(name) {
  const root = path.join(work, name);
  const socket = path.join(root, 'socket');
  const cluster = path.join(root, 'data');
  await fs.mkdir(socket, { recursive: true });
  run(path.join(serverBin, 'initdb'), ['-D', cluster, '-U', 'dr_admin', '--no-locale', '-E', 'UTF8', '--auth-local=trust', '--auth-host=reject']);
  const pgCtl = path.join(serverBin, 'pg_ctl');
  const port = 55489;
  const options = `-c listen_addresses='' -k '${socket}' -p ${port}`;
  run(pgCtl, ['-D', cluster, '-l', path.join(root, 'postgres.log'), '-o', options, '-w', 'start']);
  cleanups.push(() => run(pgCtl, ['-D', cluster, '-m', 'fast', '-w', 'stop']));
  const config = { host: socket, port, user: 'dr_admin', database: 'postgres' };
  const pool = new Pool(config);
  cleanups.push(() => pool.end());
  return { pool, config, cli: ['-h', socket, '-p', String(port), '-U', 'dr_admin', '-d', 'postgres'] };
}

async function inventory(pool) {
  const sql = await fs.readFile(path.join(__dirname, 'inventory-tables-readonly.sql'), 'utf8');
  const results = (await pool.query(sql)).filter(result => result.command === 'SELECT');
  const [tables, extra, foreign] = results.map(result => result.rows);
  assert.deepEqual(extra, []);
  assert.equal(Number(foreign[0].foreign_server_count), 0);
  assert(tables.every(row => typeof row.rows === 'string' && /^[0-9]+$/.test(row.rows)), 'Every inventory count must be present');
  return tables;
}

async function tableDigests(pool) {
  const tables = await inventory(pool);
  const digests = {};
  for (const { table, rows } of tables) {
    assert.match(table, /^[a-z_]+$/);
    const result = await pool.query(`SELECT value FROM (SELECT to_jsonb(t)::text AS value FROM public.${table} t) rows ORDER BY value COLLATE "C"`);
    assert.equal(result.rowCount, Number(rows), `Inventory does not match rows read from ${table}`);
    digests[table] = { rows: Number(rows), sha256: sha256(JSON.stringify(result.rows)) };
  }
  return digests;
}

async function loopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function startAuth(name, dump) {
  const root = path.join(work, name);
  await fs.mkdir(root);
  const port = await loopbackPort();
  const host = `127.0.0.1:${port}`;
  const config = path.join(root, 'firebase.json');
  await fs.writeFile(config, JSON.stringify({ emulators: {
    auth: { host: '127.0.0.1', port }, ui: { enabled: false },
    hub: { host: '127.0.0.1', port: await loopbackPort() },
    logging: { host: '127.0.0.1', port: await loopbackPort() }, singleProjectMode: true,
  } }));
  const env = { PATH: process.env.PATH, XDG_CONFIG_HOME: root, CI: '1', NO_UPDATE_NOTIFIER: '1' };
  const base = ['--project', project, '--config', config, '--non-interactive'];
  const args = ['emulators:start', '--only', 'auth', ...base];
  if (dump) args.push('--import', dump);
  const log = await fs.open(path.join(root, 'emulator.log'), 'w');
  const child = spawn(firebaseBin, args, { cwd: root, env, stdio: ['ignore', log.fd, log.fd] });
  await log.close();
  const exited = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill('SIGINT');
    await Promise.race([exited, delay(5000, null, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill('SIGKILL');
  };
  cleanups.push(stop);
  let ready = false;
  for (let attempt = 0; attempt < 80 && child.exitCode === null; attempt++) {
    ready = await fetch(`http://${host}/emulator/v1/projects/${project}/config`, { signal: AbortSignal.timeout(700) })
      .then(result => result.ok, () => false);
    if (ready) break;
    await delay(250);
  }
  assert(ready, `Auth emulator unavailable. See ${root}/emulator.log`);
  process.env.FIREBASE_AUTH_EMULATOR_HOST = host;
  const app = initializeApp({ projectId: project }, name);
  cleanups.push(() => deleteApp(app));
  const auth = getAuth(app);
  if (dump) {
    // The listening socket/config endpoint can be ready before account import.
    // Count the actual exported users; include import completion in recovery time.
    const metadata = JSON.parse(await fs.readFile(path.join(dump, 'firebase-export-metadata.json'), 'utf8'));
    const accounts = JSON.parse(await fs.readFile(path.join(dump, metadata.auth.path, 'accounts.json'), 'utf8'));
    let count = -1;
    for (let attempt = 0; attempt < 80; attempt++) {
      count = (await auth.listUsers()).users.length;
      if (count >= accounts.users.length) break;
      await delay(250);
    }
    assert.equal(count, accounts.users.length, 'Restored Auth import did not finish');
  }
  return {
    auth,
    exportTo: target => run(firebaseBin, ['emulators:export', target, ...base], { cwd: root, env }),
    stop,
    async signIn(user) {
      const response = await fetch(`http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ email: email(user), password, returnSecureToken: true }),
      });
      assert.equal(response.status, 200);
      const { idToken } = await response.json();
      const identity = await getAuth(app).verifyIdToken(idToken, true);
      assert.equal(identity.uid, user.uid);
      assert.equal(identity.agencyId, user.agency);
      assert.equal(identity.role, user.role);
      return identity;
    },
  };
}

async function seed(pool, auth, files) {
  await fs.mkdir(files);
  for (const { agency, uid, role, amount } of fixtures) {
    const bytes = Buffer.from(`مرفق اصطناعي ${agency}\n`, 'utf8');
    await fs.writeFile(path.join(files, agency), bytes);
    await auth.createUser({ uid, email: email({ uid }), password, emailVerified: true });
    await auth.setCustomUserClaims(uid, { agencyId: agency, role });
    await pool.query(`INSERT INTO agencies (id,name_ar,plan,subscription_status) VALUES ($1,$1,'active','active')`, [agency]);
    await pool.query('INSERT INTO users (id,agency_id,email,role) VALUES ($1,$2,$3,$4)', [uid, agency, email({ uid }), role]);
    await pool.query(`INSERT INTO documents (id,agency_id,entity_type,entity_id,file_name,file_url,file_size,uploaded_by)
      VALUES ($1,$1,'customer',$1,'recovery.txt',$2,$3,$4)`, [agency, `private://rehearsal/${agency}`, bytes.length, uid]);
    await pool.query(`INSERT INTO financial_statement_reviews (agency_id,period_from,period_to,revision,review,updated_by)
      VALUES ($1,'2026-01-01','2026-12-31',1,'{}',$2)`, [agency, uid]);
    const tx = await pool.connect();
    try {
      await tx.query('BEGIN');
      await tx.query(`INSERT INTO journal_entries (id,agency_id,entry_number,"date",total_debit_halalas,total_credit_halalas)
        VALUES ($1,$1,'DR-001','2026-12-31',$2,$2)`, [agency, amount]);
      await tx.query(`INSERT INTO journal_lines (id,entry_id,agency_id,account_code,debit_halalas,credit_halalas)
        VALUES ($1 || '-dr',$1,$1,'1100',$2,0),($1 || '-cr',$1,$1,'3100',0,$2)`, [agency, amount]);
      await tx.query('COMMIT');
    } catch (error) {
      await tx.query('ROLLBACK');
      throw error;
    } finally {
      tx.release();
    }
  }
}

async function marker(pool, id) {
  await pool.query('UPDATE agencies SET contact_hours = $1 WHERE id = $2', [id, fixtures[0].agency]);
}

async function verifyRestored(destination, restoredAuth, files) {
  await destination.pool.query(`CREATE ROLE dr_runtime LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOBYPASSRLS;
    GRANT USAGE ON SCHEMA public TO dr_runtime;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO dr_runtime;
    GRANT UPDATE (file_name) ON documents TO dr_runtime;`);
  const runtime = new Pool({ ...destination.config, user: 'dr_runtime' });
  cleanups.push(() => runtime.end());
  const roleSql = await fs.readFile(path.join(__dirname, 'inventory-runtime-role-readonly.sql'), 'utf8');
  const [role] = (await runtime.query(roleSql)).find(result => result.command === 'SELECT').rows;
  assert.equal(role.name, 'dr_runtime');
  assert(Object.entries(role).every(([key, value]) => key === 'name' || value === false));
  const tx = await runtime.connect();
  const missingContext = [];
  try {
    // The exact treatment of an absent scope is recorded, independently of the app's guards.
    const business = (await inventory(destination.pool)).filter(row => row.table !== 'gosi_rate_periods');
    assert.equal(business.length, 59);
    for (const { table } of business) {
      const { rows } = await tx.query(`SELECT count(*)::int AS count FROM ${table}`);
      if (rows[0].count > 0) missingContext.push(table);
    }
    assert.deepEqual(missingContext, [], 'Restored runtime must deny every unbound business read');
    for (const fixture of fixtures) {
      const identity = await restoredAuth.signIn(fixture);
      await tx.query('BEGIN');
      await tx.query(`SELECT set_config('app.current_agency_id',$1,true)`, [identity.agencyId]);
      const one = (await tx.query('SELECT id,agency_id,role FROM users')).rows;
      assert.deepEqual(one, [{ id: identity.uid, agency_id: identity.agencyId, role: identity.role }]);
      const docs = (await tx.query('SELECT agency_id,file_size FROM documents')).rows;
      assert.deepEqual(docs, [{ agency_id: identity.agencyId, file_size: (await fs.stat(path.join(files, identity.agencyId))).size }]);
      const journal = (await tx.query('SELECT agency_id,sum(debit_halalas)::int AS debit,sum(credit_halalas)::int AS credit FROM journal_lines GROUP BY agency_id')).rows;
      assert.deepEqual(journal, [{ agency_id: identity.agencyId, debit: fixture.amount, credit: fixture.amount }]);
      const reviews = (await tx.query('SELECT agency_id,revision FROM financial_statement_reviews')).rows;
      assert.deepEqual(reviews, [{ agency_id: identity.agencyId, revision: 1 }]);
      const restrictedUpdate = await tx.query('UPDATE documents SET file_name = $1 WHERE agency_id <> $2', ['fixture-denied', identity.agencyId]);
      assert.equal(restrictedUpdate.rowCount, 0);
      const allowedUpdate = await tx.query('UPDATE documents SET file_name = $1 WHERE agency_id = $2', ['fixture-allowed', identity.agencyId]);
      assert.equal(allowedUpdate.rowCount, 1);
      await tx.query('ROLLBACK');
    }
  } finally {
    await tx.query('ROLLBACK');
    tx.release();
  }
  return missingContext;
}

async function main() {
  assert.equal(process.argv.length, 6, 'Pass work directory, server bin directory, client bin directory, and Firebase CLI executable');
  const [base, server, client, firebase] = process.argv.slice(2).map(value => path.resolve(value));
  await fs.mkdir(base, { recursive: true });
  work = await fs.mkdtemp(path.join(await fs.realpath(base), 'recovery-'));
  // The socket path is also used in a PostgreSQL options string.
  assert.match(work, /^\/[A-Za-z0-9/_\-.]+$/);
  serverBin = server;
  clientBin = client;
  firebaseBin = firebase;
  const source = await startDatabase('source');
  await migrate(drizzle(source.pool), { migrationsFolder: path.join(webRoot, 'drizzle') });
  const clean = await inventory(source.pool);
  const policy = JSON.parse(await fs.readFile(path.join(evidenceDir, 'forbidden-resources.json'), 'utf8'));
  assert.deepEqual(clean.map(row => row.table).sort(), [...policy.requiredPublicTables].sort());
  const referenceRows = clean.filter(row => Number(row.rows) !== 0);
  assert(referenceRows.every(row => row.table === 'gosi_rate_periods'));

  const originalAuth = await startAuth('auth-source');
  assert.equal((await originalAuth.auth.listUsers()).users.length, 0);
  const sourceFiles = path.join(work, 'source-files');
  await seed(source.pool, originalAuth.auth, sourceFiles);
  const authDump = path.join(work, 'auth-export');
  const dump = path.join(work, 'source.dump');
  const objectBackup = path.join(work, 'object-backup');
  await marker(source.pool, checkpoint);
  const capturedAt = new Date().toISOString();
  const before = await tableDigests(source.pool);
  assert.equal(before.agencies.rows, fixtures.length);
  assert.equal(before.financial_statement_reviews.rows, fixtures.length);
  assert.equal(before.journal_lines.rows, fixtures.length * 2);
  run(path.join(clientBin, 'pg_dump'), [...source.cli, '--format=custom', '--no-owner', '--no-acl', '--file', dump]);
  originalAuth.exportTo(authDump);
  await fs.cp(sourceFiles, objectBackup, { recursive: true });
  const attachmentDigests = Object.fromEntries(await Promise.all(fixtures.map(async ({ agency }) => [agency, sha256(await fs.readFile(path.join(sourceFiles, agency)))])));
  await marker(source.pool, lateMarker);
  const later = new Date().toISOString();
  await originalAuth.stop();

  const recoveryStart = performance.now();
  const destination = await startDatabase('destination');
  run(path.join(clientBin, 'pg_restore'), [...destination.cli, '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl', dump]);
  const restoredFiles = path.join(work, 'restored-files');
  await fs.cp(objectBackup, restoredFiles, { recursive: true });
  const restoredAuth = await startAuth('auth-destination', authDump);
  assert.equal((await restoredAuth.auth.listUsers()).users.length, fixtures.length);
  assert.deepEqual(await tableDigests(destination.pool), before);
  for (const [agency, digest] of Object.entries(attachmentDigests)) {
    assert.equal(sha256(await fs.readFile(path.join(restoredFiles, agency))), digest);
  }
  assert.equal((await destination.pool.query('SELECT contact_hours FROM agencies WHERE id = $1', [fixtures[0].agency])).rows[0].contact_hours, checkpoint);
  assert.equal((await source.pool.query('SELECT contact_hours FROM agencies WHERE id = $1', [fixtures[0].agency])).rows[0].contact_hours, lateMarker);
  const missingContextReadableTables = await verifyRestored(destination, restoredAuth, restoredFiles);
  assert.deepEqual(await tableDigests(destination.pool), before);
  return {
    scope: 'local synthetic PostgreSQL, Firebase Auth emulator and private filesystem exercise',
    cleanTables: clean.length,
    cleanBusinessRows: 0,
    referenceRows: Number(referenceRows[0]?.rows ?? 0),
    unboundBusinessTablesChecked: 59,
    forcedBusinessTables: clean.filter(row => row.table !== 'gosi_rate_periods' && row.forced_rls).length,
    forcedTenantTables: clean.filter(row => row.tenant_owned && row.forced_rls).length,
    tenantTablesWithoutForcedRls: clean.filter(row => row.tenant_owned && !row.forced_rls).map(row => row.table),
    restoredTableDigests: Object.keys(before).length,
    restoredNonEmptyTables: Object.values(before).filter(table => table.rows > 0).length,
    restoredAttachments: Object.keys(attachmentDigests).length,
    restoredFreshSignIns: fixtures.length,
    scopedTenantSeparationPassed: true,
    missingContextReadableTables,
    capturedAt,
    observedPostCheckpointWriteAt: later,
    lastCheckpointWriteRestored: true,
    postCheckpointWriteExcluded: true,
    localRestoreAndVerificationSeconds: Math.round(performance.now() - recoveryStart) / 1000,
  };
}

process.umask(0o077);
(async () => {
  try {
    const result = await main();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup(); } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    }
  }
})();
