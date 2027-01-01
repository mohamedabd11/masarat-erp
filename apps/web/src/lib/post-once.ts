import { deliver, fingerprint, guardLegacy, type Delivery, type DeliveryContext } from './posting-delivery';
import { and, eq } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import { db, type Tx } from './db';
import { buildIdempotencyInsert, markIdempotencyComplete } from './idempotency';
import { assertPostingFields } from './posting-fields';
import { idempotencyKeys } from './schema';

export async function postOnce<T extends object>(
  agencyId: string,
  operation: 'creditNote' | 'debitNote' | 'processPayment' | 'processRefund' | 'createReceipt' | 'installmentPay' | 'treasuryTransfer'
    | 'directInvoice' | 'createInvoice' | 'supplierPayment' | 'invoiceCreditRefund' | 'treasuryAlignment' | 'ownerFunding' | 'createCustomer' | 'customerOpening',
  body: { idempotencyKey?: string },
  post: (tx: Tx, requestHash: string) => Promise<T>,
  context?: DeliveryContext,
  restore?: (tx: Tx, requestHash: string) => Promise<{ result: T; delivery?: Delivery } | undefined>,
) {
  const key = body.idempotencyKey;
  if (typeof key !== 'string' || !key.trim() || key !== key.trim() || key.length > 200) {
    throw new BusinessError('مفتاح العملية مطلوب ويجب أن يكون صالحاً', 400);
  }
  const hash = fingerprint(body);
  // Do not change the permanent request hash (also held by refund notes).
  const actor = context ? fingerprint([agencyId, operation, context.uid]) : undefined;
  return db.transaction(async tx => {
    // Claim and complete in the SAME transaction. A racing insert waits for
    // commit and replays the result, or takes the key if the first post rolls back.
    const claim = buildIdempotencyInsert(agencyId, operation, key, null);
    const [owned] = await tx.insert(idempotencyKeys)
      .values({ ...claim, status: 'pending' })
      .onConflictDoUpdate({
        target: idempotencyKeys.id,
        set: { status: 'pending', createdAt: new Date(), result: null, expiresAt: claim.expiresAt },
        setWhere: and(eq(idempotencyKeys.agencyId, agencyId),
          // A completed financial posting survives the cache TTL. Reclaiming
          // it can duplicate a partial collection or note while funds remain.
          // Pending claims are atomic with posting, so only failed rows retry.
          eq(idempotencyKeys.status, 'failed')),
      }).returning({ id: idempotencyKeys.id });

    if (!owned) {
      const [prior] = await tx.select().from(idempotencyKeys).where(and(
        eq(idempotencyKeys.id, claim.id), eq(idempotencyKeys.agencyId, agencyId),
      ));
      const saved = prior?.result as (T & { hash?: string; __actor?: string; __delivery?: Delivery & { actor?: string } }) | null;
      if (prior?.status !== 'complete' || !saved || saved.hash !== hash) {
        throw new BusinessError('مفتاح العملية مستخدم مسبقاً أو بيانات الطلب مختلفة', 409);
      }
      const { hash: _hash, __actor, __delivery, ...result } = saved;
      // A primary key and its aliases must respect the same operator scope
      // as the pending slot. Never forward the internal actor digest.
      if (context && (__delivery ? __delivery.actor : __actor) !== actor) {
        throw new BusinessError('تعذّر مطابقة المستلم. راجع المستند الأصلي قبل المتابعة', 409);
      }
      const delivery = context && !context.legacy && __delivery
        ? { receipt: __delivery.receipt, recovered: true }
        : undefined;
      return { replayed: true, result: result as T, delivery };
    }

    // A durable document outranks a pending receipt for a later, identical
    // payment. Check ownership before touching slots or shared revisions.
    const prior = await restore?.(tx, hash);
    if (prior) {
      const { result, delivery } = prior;
      await markIdempotencyComplete(tx, agencyId, operation, key, {
        ...result, hash, __actor: actor, ...(delivery && { __delivery: { ...delivery, actor } }),
      });
      return { replayed: true, result, delivery: context?.legacy ? undefined : delivery };
    }
    if (context) assertPostingFields(operation, body);
    if (context?.legacy) await guardLegacy(tx, agencyId, context.uid, operation, body);
    const { result, delivery } = context && !context.legacy
      ? await deliver(tx, agencyId, context, operation, body, () => post(tx, hash))
      : { result: await post(tx, hash), delivery: undefined };
    await markIdempotencyComplete(tx, agencyId, operation, key, {
      ...result, hash, ...(delivery ? { __delivery: { ...delivery, actor } } : actor ? { __actor: actor } : {}),
    });
    return { replayed: delivery?.recovered ?? false, result, delivery };
  });
}
