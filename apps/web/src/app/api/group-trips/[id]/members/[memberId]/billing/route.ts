import { and, eq, inArray, desc } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { verifyAuth, assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { withAgencyContext } from '@/lib/db-context';
import { agencyModuleAllowsFeature, userHasFeature } from '@/lib/user-permissions';
import { agencies, bookings, bookingLines, groupTrips, groupTripMembers, customers, invoices, auditLog } from '@/lib/schema';
import { getNextBookingNumber } from '@/lib/invoice-counter';
import { todayIsoDate } from '@/lib/report-dates';
import { requireFeature } from '@/lib/feature-access';
import { groupPriceAmounts } from '@/lib/group-pricing';

export async function POST(request: Request, { params }: { params: { id: string; memberId: string } }) {
  try {
    const { agencyId, uid, role, permissions, enabledModules } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    if ((!userHasFeature(role, permissions ?? null, 'invoices') || !agencyModuleAllowsFeature(enabledModules ?? null, 'invoices'))) throw new BusinessError('ليس لديك صلاحية لفوترة العضو', 403);
    const body = await request.json() as { customerId?: string; expectedTotalHalalas?: number; expectedServiceType?: string };
    if (!body || !Number.isSafeInteger(body.expectedTotalHalalas) || Number(body.expectedTotalHalalas) <= 0) throw new BusinessError('حدّث السعر الإجمالي للعضو قبل الفوترة', 400);
    const result = await withAgencyContext(agencyId, async tx => {
      await requireFeature(agencyId, 'invoices', tx);
      const [trip] = await tx.select().from(groupTrips).where(and(eq(groupTrips.id, params.id), eq(groupTrips.agencyId, agencyId))).for('share');
      if (!trip) throw new BusinessError('المجموعة غير موجودة', 404);
      const [member] = await tx.select().from(groupTripMembers).where(and(eq(groupTripMembers.id, params.memberId), eq(groupTripMembers.groupTripId, params.id), eq(groupTripMembers.agencyId, agencyId))).for('update');
      if (!member) throw new BusinessError('العضو غير موجود', 404);
      if (member.bookingId) {
        const [booking] = await tx.select().from(bookings).where(and(eq(bookings.id, member.bookingId), eq(bookings.agencyId, agencyId)));
        if (!booking) throw new BusinessError('رابط فاتورة العضو يحتاج مراجعة', 409);
        if (body.customerId && body.customerId !== booking.customerId) throw new BusinessError('ارتبط العضو بعميل سابق. راجع الحجز قبل تغيير عميل الفاتورة', 409);
        if (booking.totalPriceHalalas !== body.expectedTotalHalalas) throw new BusinessError('تغيّر السعر المثبت للعضو. حدّث الصفحة', 409);
        const [invoice] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.bookingId, booking.id), eq(invoices.agencyId, agencyId), inArray(invoices.type, ['380','388']), inArray(invoices.status, ['issued','partial','paid','overdue','credit_noted','refunded'])))
          .orderBy(desc(invoices.createdAt)).limit(1);
        return { bookingId: booking.id, totalHalalas: booking.totalPriceHalalas, invoiceId: invoice?.id ?? null };
      }
      if (body.expectedServiceType !== undefined && body.expectedServiceType !== trip.serviceType) throw new BusinessError('تغير تصنيف المجموعة. أعد تحميلها قبل فوترة عضو جديد.',409);
      if (member.status === 'cancelled' || ['cancelled','completed'].includes(trip.status)) throw new BusinessError('لا يمكن فوترة عضو جديد لمجموعة أو عضوية ملغاة أو مكتملة', 422);
      if (typeof trip.priceIncludesVat !== 'boolean') throw new BusinessError('حدد أولًا هل سعر المجموعة شامل الضريبة أم قبلها', 422);
      const [agency] = await tx.select({ registered: agencies.isVatRegistered, rate: agencies.vatRate }).from(agencies).where(eq(agencies.id, agencyId));
      if (!agency) throw new BusinessError('الوكالة غير موجودة', 404);
      let amounts: ReturnType<typeof groupPriceAmounts>;
      try { amounts = groupPriceAmounts(trip.pricePerPersonHalalas, trip.priceIncludesVat, agency.registered, agency.rate ?? 15); }
      catch { throw new BusinessError('سعر المجموعة أو إعداد الضريبة غير صالح', 422); }
      if (amounts.total <= 0 || amounts.total !== body.expectedTotalHalalas) throw new BusinessError('تغيّر إجمالي السعر أو الضريبة. حدّث المجموعة قبل التأكيد', 409);
      if (typeof body.customerId !== 'string' || !body.customerId) throw new BusinessError('اختر العميل الذي ستصدر له الفاتورة', 422);
      const [customer] = await tx.select().from(customers).where(and(eq(customers.id, body.customerId), eq(customers.agencyId, agencyId), eq(customers.isActive, true))).for('share');
      if (!customer) throw new BusinessError('العميل غير متاح لهذه الوكالة', 422);
      const bookingId = crypto.randomUUID(), now = new Date();
      const bookingNumber = await getNextBookingNumber(agencyId, Number(todayIsoDate(now).slice(0,4)), tx);
      const serviceType = ['umrah', 'hajj', 'package', 'flight_hotel'].includes(trip.serviceType) ? trip.serviceType : 'group_trip';
      await tx.insert(bookings).values({ id: bookingId, agencyId, bookingNumber, serviceType, customerId: customer.id, customerNameAr: customer.nameAr, customerNameEn: customer.nameEn, customerPhone: customer.phone,
        status: 'confirmed', totalPriceHalalas: amounts.total, costPriceHalalas: 0, profitHalalas: amounts.net,
        details: { source: 'group_member', groupTripId: trip.id, groupMemberId: member.id, departureDate: trip.departureDate, returnDate: trip.returnDate, revenueModel: 'principal', vatAmount: amounts.vat },
        notes: `${trip.name} — ${member.nameAr}`, createdBy: uid });
      await tx.insert(bookingLines).values({ id: crypto.randomUUID(), agencyId, bookingId, serviceType, description: `${trip.name} — ${member.nameAr}`, quantity: 1,
        unitPriceExclVatHalalas: amounts.net, totalPriceExclVatHalalas: amounts.net, vatHalalas: amounts.vat, vatRateBps: amounts.rateBps, vatCategory: amounts.vatCategory, revenueModel: 'principal' });
      await tx.update(groupTripMembers).set({ bookingId, enteredPriceHalalas: trip.pricePerPersonHalalas, priceIncludesVatSnapshot: trip.priceIncludesVat, updatedAt: now }).where(and(eq(groupTripMembers.id, member.id), eq(groupTripMembers.agencyId, agencyId)));
      await tx.insert(auditLog).values({ id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'group_member_billing', resourceId: member.id,
        after: { groupTripId: trip.id, bookingId, customerId: customer.id, priceIncludesVat: trip.priceIncludesVat, ...amounts } });
      return { bookingId, totalHalalas: amounts.total, invoiceId: null };
    });
    return NextResponse.json(result);
  } catch (error) { return handleApiError(error, 'group_member_billing_failed'); }
}
