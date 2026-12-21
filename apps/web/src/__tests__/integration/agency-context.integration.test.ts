import { afterAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB } from './test-db';
import { runWithTenant, getTenantAgencyId } from '@/lib/tenant-context';

// Exercise the real transaction hook in db.ts through a local PostgreSQL driver.
vi.mock('drizzle-orm/neon-serverless', () => ({ drizzle: () => getTestDb() }));
vi.mock('@neondatabase/serverless', () => ({ Pool: class {} }));

describe.skipIf(SKIP_IF_NO_DB)('explicit agency read scope', () => {
  afterAll(closeTestDb);

  it('rejects blank and mismatched contexts before calling the reader', async () => {
    const { readForAgency } = await import('@/lib/db-context');
    const read = vi.fn(async () => true);
    await expect(readForAgency('  ', read)).rejects.toThrow('agency context');
    await expect(runWithTenant('A', () => readForAgency('B', read))).rejects.toThrow('agency context');
    expect(read).not.toHaveBeenCalled();
  });

  it('sets the transaction-local agency, isolation level and read mode under contention', async () => {
    const { readForAgency } = await import('@/lib/db-context');
    await Promise.all(Array.from({ length: 16 }, async (_, i) => {
      const id = i % 2 ? 'A' : 'B';
      const flags = await readForAgency(id, async tx => {
        expect(getTenantAgencyId()).toBe(id);
        return (await tx.execute(sql`SELECT current_setting('app.current_agency_id', true) AS agency,
          current_setting('transaction_isolation') AS level, current_setting('transaction_read_only') AS ro`)).rows[0];
      });
      expect(flags).toEqual({ agency: id, level: 'repeatable read', ro: 'on' });
    }));
    expect(getTenantAgencyId()).toBeUndefined();
  });

  it('releases the context after a failed read', async () => {
    const { readForAgency } = await import('@/lib/db-context');
    await expect(readForAgency('A', async tx => {
      await tx.execute(sql`SELECT 1`);
      throw new Error('abort test');
    })).rejects.toThrow('abort test');
    expect(getTenantAgencyId()).toBeUndefined();
    const flags = await Promise.all(Array.from({ length: 5 }, async () =>
      (await getTestDb().execute(sql`SELECT nullif(current_setting('app.current_agency_id',true), '') AS id`)).rows[0]));
    expect(flags.every(row => row?.id === null)).toBe(true);
  });
});
