import { sql } from 'drizzle-orm';
import type { Tx } from './db';
import { BusinessError } from './api-auth';

/** Reserve an external collection reference across invoice and receipt entry points. */
export async function reservePaymentReference(tx: Tx, agencyId: string, method: string, raw: unknown) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || raw.trim().length > 200) throw new BusinessError('مرجع الدفع غير صالح', 422);
  const reference = raw.trim();
  if (!reference) return null;
  const key = JSON.stringify(['collection-reference', agencyId, method, reference.toLowerCase()]);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`);
  const result = await tx.execute(sql`
    select 1 from payments p where p.agency_id=${agencyId} and p.method=${method}
      and lower(trim(p.reference))=lower(${reference})
    union all
    select 1 from receipt_vouchers r join journal_entries j on j.id=r.journal_entry_id and j.agency_id=r.agency_id
      where r.agency_id=${agencyId} and r.method=${method} and lower(trim(j.reference))=lower(${reference})
    limit 1
  `);
  if (result.rows.length) throw new BusinessError('مرجع الدفع مسجل مسبقًا لهذه الطريقة. راجع السند السابق قبل إعادة التحصيل', 409);
  return reference;
}

/** Payout references have their own scope; collecting and paying may share a bank reference. */
export async function reservePayoutReference(tx: Tx, agencyId: string, method: string, raw: unknown) {
  if (raw == null || raw === '') return null;
  if (typeof raw !== 'string' || raw.trim().length > 200) throw new BusinessError('مرجع الصرف غير صالح', 422);
  const reference = raw.trim();
  if (!reference) return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['payout-reference', agencyId, method, reference.toLowerCase()])},0))`);
  const result = await tx.execute(sql`select 1 from supplier_payments
    where agency_id=${agencyId} and method=${method} and lower(trim(reference))=lower(${reference})
      and coalesce(is_refund, 'false') <> 'true' and original_payment_id is null limit 1`);
  if (result.rows.length) throw new BusinessError('مرجع الصرف مسجل مسبقًا لهذه الطريقة. راجع السند السابق قبل إعادة الصرف', 409);
  return reference;
}
