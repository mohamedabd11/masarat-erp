import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { sql } from 'drizzle-orm';
import { getTenantAgencyId } from './tenant-context';

const pool = new Pool({ connectionString: process.env.DATABASE_URL! });
const database = drizzle(pool);

// Only transactions entered inside a tenant scope get transaction-local RLS.
// A bare query or an await of verifyAuth alone does not guarantee that scope.
// The caller must use the transaction supplied by withAgencyContext/readForAgency.
const runTransaction = database.transaction.bind(database);
type TxArg = Parameters<Parameters<typeof runTransaction>[0]>[0];
type TxConfig = Parameters<typeof runTransaction>[1];

const tenantTransaction = <T>(
  callback: (tx: TxArg) => Promise<T>,
  config?: TxConfig,
): Promise<T> =>
  runTransaction(async (tx) => {
    const agencyId = getTenantAgencyId();
    if (agencyId) {
      const result = await tx.execute(sql`SELECT set_config('app.current_agency_id', ${agencyId}, true) AS bound`);
      if (result.rows[0]?.bound !== agencyId) throw new Error('Could not bind agency context');
    }
    return callback(tx);
  }, config);

database.transaction = tenantTransaction as typeof database.transaction;

export const db = database;

export type DB = typeof db;
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
