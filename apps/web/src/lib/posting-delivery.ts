import { createHash, randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import { buildIdempotencyInsert } from './idempotency';
import { legacyReview } from './legacy-review';
import type { Tx } from './db';
import { readForAgency, withAgencyContext } from './db-context';
import { agencyCounters, idempotencyKeys } from './schema';

export type Delivery = { receipt: string; recovered: boolean };

export function fingerprint(body: object) {
  const json = JSON.stringify(body, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))
      : value);
  return createHash('sha256').update(json).digest('hex');
}

function slot(agency: string, uid: string, operation: string, intent: string) {
  return 'delivery:v1:' + fingerprint([agency, uid, operation, intent]);
}

function intentHash(operation: string, body: object) {
  const fields: Record<string, unknown> = { ...body };
  delete fields.idempotencyKey;
  // The review snapshot must not create a fresh duplicate-delivery slot.
  if (operation === 'directInvoice') delete fields.expectedVat;
  if (operation === 'processRefund') delete fields.expectedCancelledHalalas;
  return fingerprint(fields);
}

export type DeliveryContext = { uid: string; legacy?: boolean; generation?: string; approveRepeat?: boolean };

export function deliveryUser(request: Request, uid: string): DeliveryContext {
  const protocol = request.headers?.get?.('X-Masarat-Delivery');
  if (protocol === 'v1') return { uid };
  // Headerless clients retain their response shape, but never lose actor scope.
  if (!protocol) return { uid, legacy: true };
  if (protocol !== 'v2') throw new BusinessError('إصدار تأكيد الاستلام غير مدعوم', 400);
  const generation = request.headers.get('X-Masarat-Generation');
  if (!generation || !/^[a-f0-9]{64}$/.test(generation)) {
    throw new BusinessError('يلزم التحقق من حالة العملية قبل إرسالها', 400);
  }
  return { uid, generation, approveRepeat: request.headers.get('X-Masarat-Repeat') === generation };
}

// The shared revision records no actor id, document, result or receipt. The
// personal generation still identifies which result the caller can recover.
function sharedId(agency: string, operation: string, intent: string) {
  return 'delivery:shared:' + fingerprint([agency, operation, intent]);
}

function stamp(id: string, n: string | null | undefined, revision: string, body: object) {
  return fingerprint([id, n ?? '0', revision, body]);
}

// Acquire after claiming the key and personal slot. An abort rolls this advance
// back with the posting. Competing employees cannot consume the same revision.
async function reserve(tx: Tx, agencyId: string, counterType: string) {
  const [row] = await tx.insert(agencyCounters).values({ agencyId, counterType, currentValue: 1 })
    .onConflictDoUpdate({
      target: [agencyCounters.agencyId, agencyCounters.counterType],
      set: { currentValue: sql`${agencyCounters.currentValue} + 1` },
    }).returning({ prior: sql<string>`(${agencyCounters.currentValue} - 1)::text` });
  if (!row) throw new BusinessError('تعذّر التحقق من حالة العملية', 409);
  return row.prior;
}

function reviewRequired() {
  return new BusinessError('سبق تسجيل عملية مطابقة. راجع المستند وأكّد العملية المستقلة من الواجهة المحدثة', 409);
}

function requiresLegacyReview(agency: string) {
  const policy = legacyReview(agency);
  if (policy === 'invalid') {
    console.error(JSON.stringify({ event: 'legacy_review_misconfigured' }));
    throw new BusinessError('تعذّر التحقق من سياسة التكرار. لم تُسجّل عملية جديدة. تواصل مع المسؤول.', 503);
  }
  return policy === 'required';
}

export async function guardLegacy(tx: Tx, agency: string, uid: string, operation: string, body: object) {
  const required = requiresLegacyReview(agency);
  const intent = intentHash(operation, body);
  if (required) {
    const [existing] = await tx.select({ id: idempotencyKeys.id }).from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.agencyId, agency), eq(idempotencyKeys.id, slot(agency, uid, operation, intent))));
    if (existing) throw reviewRequired();
  }
  // Even a compatibility client changes what the next v2 operator must review.
  // Replays return before this point. Failed postings roll the revision back.
  const previous = await reserve(tx, agency, sharedId(agency, operation, intent));
  if (required && previous !== '0') throw reviewRequired();
}

// Called only after the original route's authentication, feature and role gates.
// A delayed acknowledgement cannot release a later generation of this slot.
export async function acknowledge(request: Request, agency: string, uid: string, operation: string) {
  const protocol = request.headers?.get?.('X-Masarat-Delivery');
  if (protocol === 'prepare') {
    const envelope = await request.json().catch(() => null);
    const fields = envelope?.request;
    const key = fields?.idempotencyKey;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(envelope).length !== 1
        || typeof key !== 'string' || !key.trim() || key !== key.trim() || key.length > 200) {
      throw new BusinessError('بيانات التحضير غير صالحة', 400);
    }
    const intent = intentHash(operation, fields);
    const id = slot(agency, uid, operation, intent);
    const shared = sharedId(agency, operation, intent);
    const prior = buildIdempotencyInsert(agency, operation, key, null).id;
    const review = await readForAgency(agency, async tx => {
      // One round trip even when no counter or slot exists yet. Never select
      // another document's body, receipt or nonce into the preparation result.
      const { rows } = await tx.execute(sql`
        select (select current_value::text from ${agencyCounters}
                 where agency_id = ${agency} and counter_type = ${id}) as n,
               (select current_value::text from ${agencyCounters}
                 where agency_id = ${agency} and counter_type = ${shared}) as revision,
               (select result is null from ${idempotencyKeys}
                 where agency_id = ${agency} and id = ${id} and status = 'complete') as cleared,
               exists(select 1 from ${idempotencyKeys}
                 where agency_id = ${agency} and id = ${prior} and status = 'complete') as replay`);
      const row = rows[0];
      if (!row || (row.n !== null && typeof row.n !== 'string') ||
          (row.revision !== null && typeof row.revision !== 'string') ||
          (row.cleared !== null && typeof row.cleared !== 'boolean') || typeof row.replay !== 'boolean') {
        throw new BusinessError('تعذّر التحقق من حالة العملية', 409);
      }
      // A replay or pending receipt cannot create another financial entry.
      // Cleared slots created before the counter was introduced still count.
      const requiresReview = !row.replay && (row.cleared ?? (row.n !== null || row.revision !== null));
      return { generation: stamp(id, row.n, row.revision ?? '0', fields), requiresReview };
    });
    return Response.json(review, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (protocol !== 'ack') return null;
  const body = await request.json().catch(() => null);
  const receipt = body?.receipt;
  if (typeof receipt !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(receipt) ||
      Object.keys(body).length !== 1) {
    throw new BusinessError('إيصال الاستلام غير صالح', 400);
  }
  const id = slot(agency, uid, operation, receipt.slice(0, 64));
  // Serialize with deliver on the same slot. Duplicate and stale receipts
  // must never advance the generation or invalidate another preparation.
  await withAgencyContext(agency, async tx => {
    const [cleared] = await tx.update(idempotencyKeys).set({ result: null }).where(and(
      eq(idempotencyKeys.id, id), eq(idempotencyKeys.agencyId, agency),
      eq(idempotencyKeys.status, 'complete'),
      sql`${idempotencyKeys.result}->>'nonce' = ${receipt.slice(65)}`,
    )).returning({ id: idempotencyKeys.id });
    if (!cleared) return;
    await tx.insert(agencyCounters).values({ agencyId: agency, counterType: id, currentValue: 1 })
      .onConflictDoUpdate({
        target: [agencyCounters.agencyId, agencyCounters.counterType],
        set: { currentValue: sql`${agencyCounters.currentValue} + 1` },
      });
  });
  // Do not reveal whether a receipt exists in another account.
  return Response.json({ success: true });
}

// Recover only the receipt belonging to this exact note. A later refund
// may have the same intent but must keep its own acknowledgement.
export async function refundReceipt(tx: Tx, agency: string, uid: string, body: object, creditNoteId: string) {
  const intent = intentHash('processRefund', body);
  const [row] = await tx.select({ pending: idempotencyKeys.result }).from(idempotencyKeys).where(and(
    eq(idempotencyKeys.id, slot(agency, uid, 'processRefund', intent)),
    eq(idempotencyKeys.agencyId, agency), eq(idempotencyKeys.status, 'complete'),
  ));
  const pending = row?.pending as { nonce?: unknown; result?: { creditNoteId?: unknown } } | null;
  if (pending?.result?.creditNoteId !== creditNoteId || typeof pending.nonce !== 'string' ||
      !/^[a-f0-9]{64}$/.test(pending.nonce)) return undefined;
  return { receipt: intent + '.' + pending.nonce, recovered: true };
}

// Lock after the operation key, before invoking any financial callback. We keep
// only the unacknowledged result, never the request or a browser credential.
export async function deliver<T extends object>(
  tx: Tx, agency: string, context: DeliveryContext, operation: string, body: object, post: () => Promise<T>,
): Promise<{ result: T; delivery: Delivery }> {
  const intent = intentHash(operation, body);
  const id = slot(agency, context.uid, operation, intent);
  const where = and(eq(idempotencyKeys.id, id), eq(idempotencyKeys.agencyId, agency),
    eq(idempotencyKeys.status, 'complete'));
  const [created] = await tx.insert(idempotencyKeys).values({ id, agencyId: agency, status: 'complete', result: null })
    .onConflictDoNothing({ target: idempotencyKeys.id }).returning({ id: idempotencyKeys.id });
  const [row] = await tx.select({ pending: idempotencyKeys.result }).from(idempotencyKeys)
    .where(where).for('update');
  if (!row) throw new BusinessError('تعذّر التحقق من إيصال الاستلام', 409);
  const shared = sharedId(agency, operation, intent);
  const revision = row.pending === null ? await reserve(tx, agency, shared) : undefined;
  if (context.generation) {
    const { rows } = await tx.execute(sql`
      select (select current_value::text from ${agencyCounters}
               where agency_id = ${agency} and counter_type = ${id}) as n,
             (select current_value::text from ${agencyCounters}
               where agency_id = ${agency} and counter_type = ${shared}) as latest`);
    const current = rows[0];
    if (!current || (current.n !== null && typeof current.n !== 'string') ||
        (current.latest !== null && typeof current.latest !== 'string')) {
      throw new BusinessError('تعذّر التحقق من حالة العملية', 409);
    }
    // Two tabs of the same operator may prepare before either has posted.
    // The earlier stamp can recover only this operator's still-pending receipt.
    const earlier = (row.pending as { revision?: string } | null)?.revision;
    if (context.generation !== stamp(id, current.n, revision ?? current.latest ?? '0', body) &&
        !(typeof earlier === 'string' && context.generation === stamp(id, current.n, earlier, body))) {
      throw new BusinessError('تغيّرت حالة العملية. راجع المستند السابق قبل إنشاء عملية أخرى', 409);
    }
    if (revision !== undefined && (!created || current.n !== null || revision !== '0') && !context.approveRepeat) {
      throw reviewRequired();
    }
  } else if (revision !== undefined && requiresLegacyReview(agency) &&
             (!created || revision !== '0')) {
    throw reviewRequired();
  }
  if (row.pending !== null) {
    const saved = row.pending as { nonce: string; result: T };
    if (typeof saved.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(saved.nonce) ||
        !saved.result || typeof saved.result !== 'object' || Array.isArray(saved.result)) {
      throw new BusinessError('يلزم التحقق من العملية السابقة', 409);
    }
    return { result: saved.result, delivery: { receipt: intent + '.' + saved.nonce, recovered: true } };
  }
  const result = await post();
  const nonce = randomBytes(32).toString('hex');
  await tx.update(idempotencyKeys).set({ result: { nonce, result, revision }, createdAt: new Date() }).where(where);
  return { result, delivery: { receipt: intent + '.' + nonce, recovered: false } };
}
