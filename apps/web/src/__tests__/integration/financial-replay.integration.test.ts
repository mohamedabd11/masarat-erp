import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB } from './test-db';
import { idempotencyKeys } from '@/lib/schema';
import { postOnce } from '@/lib/post-once';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
const agency = 'replay-' + crypto.randomUUID();
const expired = new Date('2000-01-01T00:00:00Z');
const operations = ['creditNote', 'debitNote', 'processPayment', 'processRefund', 'createReceipt',
  'installmentPay', 'treasuryTransfer', 'directInvoice', 'createInvoice', 'supplierPayment'] as const;

describe.skipIf(SKIP_IF_NO_DB)('financial posting keys on PostgreSQL', () => {
  afterEach(async () => {
    await getTestDb().delete(idempotencyKeys).where(eq(idempotencyKeys.agencyId, agency));
  });
  afterAll(closeTestDb);

  for (const operation of operations) it('keeps expired completed keys for ' + operation, async () => {
    const post = vi.fn(async () => ({ id: crypto.randomUUID() }));
    const body = { idempotencyKey: 'one', lines: [{ qty: 1, amount: 125 }] };
    const first = await postOnce(agency, operation, body, post);
    await getTestDb().update(idempotencyKeys).set({ expiresAt: expired })
      .where(eq(idempotencyKeys.agencyId, agency));
    const reordered = { lines: [{ amount: 125, qty: 1 }], idempotencyKey: 'one' };
    const retries = await Promise.all([postOnce(agency, operation, reordered, post), postOnce(agency, operation, body, post)]);
    for (const retry of retries) expect(retry).toEqual({ replayed: true, result: first.result });
    const changed = { ...body, lines: [{ qty: 2, amount: 125 }] };
    await expect(postOnce(agency, operation, changed, post)).rejects.toMatchObject({ status: 409 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  for (const status of ['complete', 'pending']) it('blocks unverifiable ' + status + ' even after expiry', async () => {
    const post = vi.fn(async () => ({ id: 'new' }));
    await getTestDb().insert(idempotencyKeys).values({
      id: agency + '_supplierPayment_old', agencyId: agency, result: { id: 'old' }, status, expiresAt: expired,
    });
    await expect(postOnce(agency, 'supplierPayment', { idempotencyKey: 'old' }, post)).rejects.toMatchObject({ status: 409 });
    expect(post).not.toHaveBeenCalled();
  });

  it('rolls back a failed posting and permits one retry of the failed key', async () => {
    await getTestDb().insert(idempotencyKeys).values({
      id: agency + '_directInvoice_retry', agencyId: agency, status: 'failed', expiresAt: expired,
    });
    const intent = { idempotencyKey: 'retry' };
    await expect(postOnce(agency, 'directInvoice', intent, async () => { throw new Error('abort'); })).rejects.toThrow('abort');
    const post = vi.fn(async () => ({ id: 'once' }));
    await Promise.all([postOnce(agency, 'directInvoice', intent, post), postOnce(agency, 'directInvoice', intent, post)]);
    expect(post).toHaveBeenCalledTimes(1);
  });
});
