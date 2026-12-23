import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { bookings, suppliers } from '@/lib/schema';
import { verifyAuth, assertRole, ROLES_ACCOUNTANT_UP, BusinessError, handleApiError } from '@/lib/api-auth';
import { bookingSupplierRemaining } from '@/lib/supplier-payment-balances';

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
   const bookingRemainingHalalas = await bookingSupplierRemaining(tx, agencyId, bookingId, supplierId);
   return { payableHalalas, bookingRemainingHalalas, suggestedHalalas: Math.min(payableHalalas, bookingRemainingHalalas) };
  });
  return NextResponse.json(preview);
 } catch (error) { return handleApiError(error, 'supplier_payment_preview_failed'); }
}
