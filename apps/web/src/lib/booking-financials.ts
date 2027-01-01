/**
 * Canonical financial layer for booking_lines.
 *
 * All financial totals on the bookings table are DERIVED values — they must
 * be kept in sync with booking_lines whenever lines are created or changed.
 *
 * Rule: IF financial calculation needed → use booking_lines.
 *       IF booking.totalPriceHalalas is read → it was derived from booking_lines.
 *
 * Call syncBookingTotalsFromLines() inside a transaction whenever non-legacy
 * lines are added, updated, or cancelled on a booking.
 */
import { eq, and, ne } from 'drizzle-orm';
import { BusinessError } from '@/lib/api-auth';
import { bookings, bookingLines, invoices, agencies } from '@/lib/schema';
import type { db as DbType } from '@/lib/db';

type Tx = Parameters<Parameters<typeof DbType.transaction>[0]>[0];

// Serialize financial edits and invoicing on the same tenant-scoped row.
// Check invoices in a separate statement after waiting, so READ COMMITTED
// sees any invoice committed by the preceding holder (including drafts).
export async function lockBookingForLineChange(
  tx: Tx, bookingId: string, agencyId: string, action: 'add' | 'cancel' | 'supplier',
) {
  const [booking] = await tx.select({
    gross: bookings.totalPriceHalalas, cost: bookings.costPriceHalalas, profit: bookings.profitHalalas,
    status: bookings.status, registered: agencies.isVatRegistered, rate: agencies.vatRate,
  }).from(bookings).innerJoin(agencies, eq(agencies.id, bookings.agencyId))
    .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)))
    .for('update', { of: bookings });
  if (!booking) throw new BusinessError('الحجز غير موجود', 404);
  if (booking.status === 'cancelled') {
    if (action === 'add') throw new BusinessError('لا يمكن إضافة سطر لحجز ملغي', 422);
    throw new BusinessError('الحجز ملغى بالفعل', 400);
  }
  const [live] = await tx.select({ id: invoices.id }).from(invoices)
    .where(and(eq(invoices.bookingId, bookingId), eq(invoices.agencyId, agencyId),
      ne(invoices.status, 'cancelled'))).limit(1);
  if (live) {
    if (action === 'supplier') throw new BusinessError('لا يمكن تغيير مورد بند له فاتورة سارية', 422);
    throw new BusinessError(action === 'add'
      ? 'لا يمكن إضافة خدمات بعد إصدار الفاتورة — استخدم إشعاراً مديناً لإضافة رسوم'
      : 'لا يمكن إلغاء سطر حجز له فاتورة سارية — استخدم الاسترداد أو أصدر إشعاراً دائناً أولاً', 422);
  }
  // A backfilled row contains the entire historic amount, not an addend.
  // Some pre-migration bookings have the amount but no backfill at all.
  const sources = await tx.selectDistinct({ legacy: bookingLines.isLegacy }).from(bookingLines)
    .where(and(eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, bookingId),
      eq(bookingLines.status, 'active')));
  if (sources.some(row => row.legacy) ||
      (sources.length === 0 && [booking.gross, booking.cost, booking.profit].some(n => n !== 0))) {
    throw new BusinessError('للحجز مبالغ تاريخية تحتاج إلى مراجعة قبل تعديل البنود', 422);
  }
  return booking;
}

/**
 * Recomputes booking.totalPriceHalalas, costPriceHalalas, and profitHalalas
 * from the active non-legacy booking_lines and writes them back to the booking.
 *
 * Only call after a non-legacy mutation under the booking lock. Cancelling
 * the last such line clears the derived amounts. Legacy-only bookings never enter here.
 */
export async function syncBookingTotalsFromLines(
  bookingId: string,
  agencyId: string,
  tx: Tx,
): Promise<void> {
  const activeLines = await tx.select({
    totalPriceExclVatHalalas: bookingLines.totalPriceExclVatHalalas,
    vatHalalas:               bookingLines.vatHalalas,
    totalCostHalalas:         bookingLines.totalCostHalalas,
  })
  .from(bookingLines)
  .where(and(
    eq(bookingLines.bookingId, bookingId),
    eq(bookingLines.agencyId,  agencyId),
    eq(bookingLines.status,    'active'),
    eq(bookingLines.isLegacy,  false),
  ));

  const totalPrice  = activeLines.reduce((s, l) => s + l.totalPriceExclVatHalalas + l.vatHalalas, 0);
  const totalCost   = activeLines.reduce((s, l) => s + l.totalCostHalalas, 0);
  const totalProfit = totalPrice - totalCost;

  if (![totalPrice, totalCost, totalProfit].every(Number.isSafeInteger)) {
    throw new BusinessError('إجماليات الحجز تتجاوز النطاق الآمن', 422);
  }

  await tx.update(bookings)
    .set({
      totalPriceHalalas: totalPrice,
      costPriceHalalas:  totalCost,
      profitHalalas:     totalProfit,
      updatedAt:         new Date(),
    })
    .where(and(
      eq(bookings.id,       bookingId),
      eq(bookings.agencyId, agencyId),
    ));
}
