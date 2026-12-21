import type { Tx } from './db';
import { idempotencyKeys } from './schema';

const TTL_MS = 24 * 60 * 60 * 1000;

export function buildIdempotencyInsert(
  agencyId: string,
  operation: string,
  key: string,
  result: unknown,
  tx?: Tx,
): typeof idempotencyKeys.$inferInsert {
  void tx; // accepted but not needed here — caller inserts via tx
  return {
    id:        `${agencyId}_${operation}_${key}`,
    agencyId,
    status:    'complete',
    result,
    expiresAt: new Date(Date.now() + TTL_MS),
  };
}

// Finalize the claimed row in the same transaction as the financial posting.
export async function markIdempotencyComplete(
  tx: Tx,
  agencyId: string,
  operation: string,
  key: string,
  result: unknown,
): Promise<void> {
  const values = buildIdempotencyInsert(agencyId, operation, key, result);
  await tx
    .insert(idempotencyKeys)
    .values(values)
    .onConflictDoUpdate({
      target: idempotencyKeys.id,
      set: {
        status:    'complete',
        result:    (values.result ?? null) as Record<string, unknown> | null,
        expiresAt: values.expiresAt,
      },
    });
}
