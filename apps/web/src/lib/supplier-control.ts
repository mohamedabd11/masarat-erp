import { and, eq, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { GL } from './gl-accounts';
import { invoices, bookingLines, journalEntries, journalLines, suppliers } from './schema';
import { BusinessError } from './api-auth';
import { allocateExact } from './reversal-allocation';
import { allocateProRata } from './supplier-aging';

// One row per original sale, including both refunds and credit notes. Query
// posted AP debits, since the gross customer credit may include a retained fee.
export function supplierCredits(tx: Tx, agencyId: string, originalId?: string, asOf?: string) {
  return tx.select({
    invoiceId: invoices.originalInvoiceId,
    reversed: sql<string>`sum(${journalLines.debitHalalas} - ${journalLines.creditHalalas})`.as('reversed'),
  }).from(invoices)
    .innerJoin(journalEntries, eq(journalEntries.id, invoices.journalEntryId))
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(and(
      eq(invoices.agencyId, agencyId), eq(invoices.type, '381'), ne(invoices.status, 'cancelled'),
      originalId ? eq(invoices.originalInvoiceId, originalId) : undefined,
      asOf ? lte(journalEntries.date, asOf) : undefined,
      eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true), ne(journalEntries.source, 'closing'),
      eq(journalLines.agencyId, agencyId), eq(journalLines.accountCode, GL.payableSupplier.code),
    )).groupBy(invoices.originalInvoiceId);
}

export type Cost = { supplierId: string | null; totalCostHalalas: number };

// Preserve the share of unattributed costs in the denominator. Sort for a
// deterministic remainder split even if Postgres changes the row order.
export function remainingCosts(costs: Cost[], reversed: number, base: number | null = null, includeUnassigned = false) {
  const weights = new Map<string, number>();
  let total = 0;
  for (const cost of costs) {
    if (cost.totalCostHalalas <= 0) continue;
    const id = cost.supplierId ?? '';
    weights.set(id, (weights.get(id) ?? 0) + cost.totalCostHalalas);
    total += cost.totalCostHalalas;
  }
  const remaining = new Map([...weights].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  // Reconstruct the old allocations exactly at the opt-in point. Only the
  // residual is apportioned with the monotone rule. Unassigned costs must
  // participate until after both allocations, even when there is no vendor.
  if (base !== null && (![base, total, reversed].every(Number.isSafeInteger)
      || base < 0 || base > reversed || reversed > total)) {
    throw new BusinessError('تعذّر مطابقة تكاليف الموردين عند تغيير طريقة التوزيع', 409);
  }
  const shares = allocateProRata(base ?? Math.min(total, reversed), remaining);
  for (const [id, amount] of remaining) remaining.set(id, amount - (shares.get(id) ?? 0));
  if (base !== null) {
    const parts = allocateExact(reversed - base, [...remaining.values()]);
    let index = 0;
    for (const [id, amount] of remaining) remaining.set(id, amount - parts[index++]!);
  }
  if (!includeUnassigned) remaining.delete('');
  return remaining;
}

// Call inside the original invoice lock after posting the reversing entry.
// Use cumulative amounts so successive notes do not round the same share twice.
export async function reverseSupplierCosts(
  tx: Tx, agencyId: string, bookingId: string, originalId: string,
  amount: number, now: Date, kind: 'note' | 'cancel',
  lockedBase: number | null = null,
) {
  if (amount <= 0) return;
  const costs = await tx.select({
    supplierId: bookingLines.supplierId, totalCostHalalas: bookingLines.totalCostHalalas,
  }).from(bookingLines).where(and(
    eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, bookingId),
    eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false),
  ));
  const reversed = kind === 'cancel' ? amount : Number((await supplierCredits(tx, agencyId, originalId))[0]?.reversed ?? 0);
  // The caller already holds the original invoice lock. A persisted zero
  // is a real transition, not a missing value. Never switch an opted-in
  // invoice back when the rollout setting is subsequently disabled.
  let base = lockedBase;
  if (kind === 'note' && base === null && costs.length &&
      process.env.MASARAT_MONOTONE_SUPPLIER_CREDITS === 'true') {
    base = reversed - amount;
    const [saved] = await tx.update(invoices).set({ supplierReversalBaseHalalas: base })
      .where(and(eq(invoices.id, originalId), eq(invoices.agencyId, agencyId),
        sql`${invoices.supplierReversalBaseHalalas} is null`)).returning({ id: invoices.id });
    if (!saved) throw new BusinessError('تغير أساس توزيع الموردين. أعد تحميل الفاتورة', 409);
  }
  const before = remainingCosts(costs, reversed - amount, base);
  const after = remainingCosts(costs, reversed, base);
  for (const [id, prior] of before) {
    const delta = prior - (after.get(id) ?? 0);
    if (!delta) continue;
    await tx.update(suppliers)
      .set({ balanceHalalas: sql`${suppliers.balanceHalalas} - ${delta}`, updatedAt: now })
      .where(and(eq(suppliers.id, id), eq(suppliers.agencyId, agencyId)));
  }
}
