import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from './db';
import { auditLog } from './schema';

/** Historical rows have no proven provider/source; never infer one from a currency code. */
export async function rateProvenance(agencyId: string, rates: readonly { id: string; rate: number; effectiveDate: string }[]) {
  const ids = rates.map(row => row.id);
  const expected = new Map(rates.map(row => [row.id, row]));
  const sources = new Map<string, { source: 'manual' | 'unrecorded'; recordedAt: string | null }>();
  if (!ids.length) return sources;
  const rows = await db.select({ id: auditLog.resourceId, after: auditLog.after, date: auditLog.createdAt }).from(auditLog)
    .where(and(eq(auditLog.agencyId, agencyId), eq(auditLog.resource, 'exchange_rate'), inArray(auditLog.resourceId, ids)))
    .orderBy(desc(auditLog.createdAt));
  for (const row of rows) {
    if (!row.id || sources.has(row.id) || (row.after as { source?: string } | null)?.source !== 'manual') continue;
    const snapshot = row.after as { rate?: number; effectiveDate?: string };
    if (snapshot.rate !== expected.get(row.id)?.rate || snapshot.effectiveDate !== expected.get(row.id)?.effectiveDate) continue;
    sources.set(row.id, { source: 'manual', recordedAt: row.date.toISOString() });
  }
  return sources;
}
