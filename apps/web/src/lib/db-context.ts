import { db, type Tx } from './db';
import { getTenantAgencyId, runWithTenant } from './tenant-context';

/** Use only the supplied transaction. db.ts binds its connection before the callback. */
export async function withAgencyContext<T>(
  agencyId: string,
  callback: (tx: Tx) => Promise<T>,
  config?: Parameters<typeof db.transaction>[1],
): Promise<T> {
  const current = getTenantAgencyId();
  if (typeof agencyId !== 'string' || !agencyId.trim() || (current && current !== agencyId)) {
    throw new Error('Missing or conflicting agency context');
  }
  return runWithTenant(agencyId, () => db.transaction(callback, config));
}

export function readForAgency<T>(agencyId: string, callback: (tx: Tx) => Promise<T>) {
  return withAgencyContext(agencyId, callback, {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}
