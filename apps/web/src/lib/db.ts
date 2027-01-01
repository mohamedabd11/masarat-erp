import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { sql } from 'drizzle-orm';
import { getTenantAgencyId, hasServiceContext } from './tenant-context';
import { getAdminDatabaseUrl } from './admin-database-url';

const pool = new Pool({ connectionString: process.env.DATABASE_URL! });

// Drizzle's bare queries use Pool.query; transactions use a checked-out client.
// Bind every bare query on its own connection/transaction. SET LOCAL is cleared
// on both COMMIT and ROLLBACK, including when the connection is reused by B.
// Never fall back to a global connection for an unbound ordinary request.
pool.query = ((text: unknown, values?: unknown, callback?: unknown) => {
  const done = (typeof values === 'function' ? values : callback) as
    ((error: unknown, result?: unknown) => void) | undefined;
  const parameters = typeof values === 'function' ? undefined : values;
  const execute = async () => {
    const agencyId = getTenantAgencyId();
    if (!agencyId) throw new Error('Missing agency context');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_agency_id', $1, true)", [agencyId]);
      const result = await client.query(text as Parameters<typeof client.query>[0], parameters as never);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  const pending = execute();
  if (done) { void pending.then(result => done(null, result), error => done(error)); return; }
  return pending;
}) as typeof pool.query;

const database = drizzle(pool);
const runTransaction = database.transaction.bind(database);
type TxArg = Parameters<Parameters<typeof runTransaction>[0]>[0];
type TxConfig = Parameters<typeof runTransaction>[1];

database.transaction = (<T>(callback: (tx: TxArg) => Promise<T>, config?: TxConfig): Promise<T> => {
  const agencyId = getTenantAgencyId();
  if (!agencyId) return Promise.reject(new Error('Missing agency context'));
  return runTransaction(async tx => {
    const result = await tx.execute(sql`SELECT set_config('app.current_agency_id', ${agencyId}, true) AS bound`);
    if (result.rows[0]?.bound !== agencyId) throw new Error('Could not bind agency context');
    return callback(tx);
  }, config);
}) as typeof database.transaction;

let serviceDatabase: typeof database | undefined;
function getServiceDatabase() {
  if (!hasServiceContext()) throw new Error('Missing service authorization');
  if (!serviceDatabase) {
    const url = getAdminDatabaseUrl();
    if (!url) throw new Error('ADMIN_DATABASE_URL is required for authorized service work');
    const servicePool = new Pool({ connectionString: url });
    const query = servicePool.query.bind(servicePool);
    servicePool.query = ((...args: unknown[]) => {
      if (!hasServiceContext()) throw new Error('Missing service authorization');
      return Reflect.apply(query, servicePool, args);
    }) as typeof servicePool.query;
    serviceDatabase = drizzle(servicePool);
    const transaction = serviceDatabase.transaction.bind(serviceDatabase);
    serviceDatabase.transaction = ((...args: Parameters<typeof transaction>) => {
      if (!hasServiceContext()) throw new Error('Missing service authorization');
      return transaction(...args);
    }) as typeof serviceDatabase.transaction;
  }
  return serviceDatabase;
}

// Global work is explicit and authenticated by platform-admin-auth / cron-auth.
// runWithTenant temporarily downgrades that scope to the restricted runtime role.
export const db: typeof database = new Proxy(database, {
  get(target, property) {
    const selected = hasServiceContext() ? getServiceDatabase() : target;
    const value = Reflect.get(selected, property, selected);
    return typeof value === 'function' ? value.bind(selected) : value;
  },
});

export type DB = typeof db;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
