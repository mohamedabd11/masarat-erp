import { NextResponse } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { bookings, bookingLines, suppliers, supplierPayments, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ROLES_ACCOUNTANT_UP, BusinessError, handleApiError } from '@/lib/api-auth';
export async function GET(request: Request) {
 try {
  const { agencyId, role } = await verifyAuth(request);
  assertRole(role, [...ROLES_ACCOUNTANT_UP]);
  const search = new URL(request.url).searchParams, supplierId = search.get('supplierId'), bookingId = search.get('bookingId');
  if (!supplierId) throw new BusinessError('اختر المورد', 400);
  const preview = await readForAgency(agencyId, async tx => {
   const [supplier] = await tx.select({ balance: suppliers.balanceHalalas }).from(suppliers)
    .where(and(eq(suppliers.id, supplierId), eq(suppliers.agencyId, agencyId), eq(suppliers.isActive, true)));
   if (!supplier) throw new BusinessError('المورد غير موجود', 404);
   const payableHalalas = Math.max(0, supplier.balance);
   if (!bookingId) return { payableHalalas, suggestedHalalas: payableHalalas };
   const [booking] = await tx.select({ id: bookings.id }).from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));
   if (!booking) throw new BusinessError('الحجز غير موجود', 404);
   const [cost] = await tx.select({ total: sql<number>`coalesce(sum(${bookingLines.totalCostHalalas}), 0)` }).from(bookingLines)
    .where(and(eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, bookingId), eq(bookingLines.supplierId, supplierId), eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false)));
   const [paid] = await tx.select({ total: sql<number>`coalesce(sum(coalesce((select sum(${journalLines.debitHalalas} - ${journalLines.creditHalalas}) from ${journalLines} where ${journalLines.agencyId} = ${agencyId} and ${journalLines.entryId} = ${supplierPayments.journalEntryId} and ${journalLines.accountCode} = '2000'), case when ${supplierPayments.isRefund} = 'true' then -abs(${supplierPayments.amountHalalas}) else ${supplierPayments.amountHalalas} end)), 0)` }).from(supplierPayments)
    .where(and(eq(supplierPayments.agencyId, agencyId), eq(supplierPayments.bookingId, bookingId), eq(supplierPayments.supplierId, supplierId), eq(supplierPayments.expenseCategory, 'supplier'), inArray(supplierPayments.status, ['completed', 'reversed'])));
   const bookingRemainingHalalas = Math.max(0, Number(cost?.total ?? 0) - Number(paid?.total ?? 0));
   return { payableHalalas, bookingRemainingHalalas, suggestedHalalas: Math.min(payableHalalas, bookingRemainingHalalas) };
  });
  return NextResponse.json(preview);
 } catch (error) { return handleApiError(error, 'supplier_payment_preview_failed'); }
}
