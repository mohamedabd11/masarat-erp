import { assertGroupCapacity } from '@/lib/group-capacity';
import { NextResponse } from 'next/server';
import { eq, and, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { groupTrips, groupTripMembers, bookings, bookingLines, invoices, auditLog } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP } from '@/lib/api-auth';

type RouteCtx = { params: { id: string; memberId: string } };

const VALID_VISA_STATUSES = new Set(['pending', 'applied', 'approved', 'received', 'rejected']);
const VALID_MEMBER_STATUSES = new Set(['registered', 'confirmed', 'cancelled']);
const VALID_ROOM_TYPES = new Set(['single', 'double', 'triple', 'quad']);

// ── PATCH — update member ─────────────────────────────────────────────────────
export async function PATCH(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, uid } = await verifyAuth(req);
    assertRole(role, [...ROLES_AGENT_UP]);
    const { id: groupTripId, memberId } = params;

    // Verify trip belongs to agency
    const [trip] = await db.select({ id: groupTrips.id, status: groupTrips.status })
      .from(groupTrips)
      .where(and(eq(groupTrips.id, groupTripId), eq(groupTrips.agencyId, agencyId)));
    if (!trip) return NextResponse.json({ error: 'الرحلة غير موجودة' }, { status: 404 });
    if (trip.status === 'cancelled') {
      return NextResponse.json({ error: 'لا يمكن تعديل أعضاء رحلة ملغاة' }, { status: 422 });
    }

    const [member] = await db.select({ id: groupTripMembers.id })
      .from(groupTripMembers)
      .where(and(
        eq(groupTripMembers.id, memberId),
        eq(groupTripMembers.groupTripId, groupTripId),
        eq(groupTripMembers.agencyId, agencyId),
      ));
    if (!member) return NextResponse.json({ error: 'العضو غير موجود' }, { status: 404 });

    const body = await req.json() as Record<string, unknown>;
    const now  = new Date();

    if (body['visaStatus'] !== undefined && !VALID_VISA_STATUSES.has(body['visaStatus'] as string)) {
      return NextResponse.json({ error: 'حالة التأشيرة غير صالحة' }, { status: 400 });
    }
    if (body['status'] !== undefined && !VALID_MEMBER_STATUSES.has(body['status'] as string)) {
      return NextResponse.json({ error: 'حالة العضو غير صالحة' }, { status: 400 });
    }
    if (body['roomType'] !== undefined && body['roomType'] !== null && !VALID_ROOM_TYPES.has(body['roomType'] as string)) {
      return NextResponse.json({ error: 'نوع الغرفة غير صالح' }, { status: 400 });
    }

    const allowedFields = new Set(['nameAr','nameEn','phone','passportNumber','passportExpiry','nationality','visaStatus','visaNumber','visaExpiry','roomType','notes','status']);
    if (Object.keys(body).some(key => !allowedFields.has(key))) throw new BusinessError('حقول عضو غير مدعومة', 400);
    const patch: Record<string, unknown> = { updatedAt: now };
    for (const [k, v] of Object.entries(body)) {
      if (allowedFields.has(k)) patch[k] = v;
    }

    await db.transaction(async (tx) => {
      const [currentTrip] = await tx.select().from(groupTrips).where(and(eq(groupTrips.id, groupTripId), eq(groupTrips.agencyId, agencyId))).for('update');
      if (!currentTrip || currentTrip.status === 'cancelled') throw new BusinessError('المجموعة غير متاحة للتعديل', 422);
      const [locked] = await tx.select().from(groupTripMembers).where(and(eq(groupTripMembers.id, memberId), eq(groupTripMembers.groupTripId, groupTripId), eq(groupTripMembers.agencyId, agencyId))).for('update');
      if (!locked) throw new BusinessError('العضو غير موجود', 404);
      if (locked.bookingId && body.status === 'cancelled' && locked.status !== 'cancelled') {
        const [booking] = await tx.select({ status: bookings.status, paid: bookings.paidHalalas }).from(bookings)
          .where(and(eq(bookings.agencyId, agencyId), eq(bookings.id, locked.bookingId))).for('update');
        if (!booking || booking.paid !== 0) {
          throw new BusinessError('ألغِ الحجز المرتبط وأكمل رد المبالغ المستحقة قبل إلغاء العضوية', 422);
        }
        const documents = await tx.select({
          status: invoices.status, total: invoices.totalHalalas, credited: invoices.creditedHalalas,
          cancelled: invoices.cancelledHalalas, paid: invoices.paidHalalas,
        }).from(invoices).where(and(
          eq(invoices.agencyId, agencyId), eq(invoices.bookingId, locked.bookingId), inArray(invoices.type, ['380','388','383']),
        ));
        const hasOpenDocument = documents.some(doc => doc.status !== 'draft' && (
          doc.paid !== 0 || (doc.status !== 'cancelled' && Math.max(doc.credited, doc.cancelled) < doc.total)
        ));
        if (hasOpenDocument) throw new BusinessError('سوِّ الفواتير والإشعارات المدينة ورد المبالغ المستحقة قبل إلغاء العضوية', 422);
        if (booking.status !== 'cancelled') {
          const hasFinalDocument = documents.some(doc => doc.status !== 'draft');
          if (!['confirmed', 'completed'].includes(booking.status) || !hasFinalDocument) {
            throw new BusinessError('ألغِ الحجز المرتبط قبل إلغاء العضوية', 422);
          }
          await tx.update(bookings).set({ status: 'cancelled', updatedAt: now })
            .where(and(eq(bookings.agencyId, agencyId), eq(bookings.id, locked.bookingId)));
          await tx.update(bookingLines).set({ status: 'cancelled', operationalStatus: 'cancelled', cancelledAt: now, updatedAt: now })
            .where(and(eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, locked.bookingId), eq(bookingLines.status, 'active')));
          await tx.insert(auditLog).values({ id: crypto.randomUUID(), agencyId, userId: uid, action: 'cancel',
            resource: 'booking', resourceId: locked.bookingId, before: { status: booking.status },
            after: { status: 'cancelled', groupTripId, memberId },
          });
        }
      }
      if (locked.bookingId && locked.status === 'cancelled' && body.status !== undefined && body.status !== 'cancelled') {
        throw new BusinessError('لا يمكن إعادة تسجيل عضوية أُلغي حجزها المرتبط. أنشئ عضوية جديدة.', 422);
      }
      if (locked.status === 'cancelled' && body.status !== undefined && body.status !== 'cancelled') await assertGroupCapacity(tx, agencyId, groupTripId, currentTrip.capacity, 1);
      await tx.update(groupTripMembers)
        .set(patch as Partial<typeof groupTripMembers.$inferInsert>)
        .where(and(
          eq(groupTripMembers.id, memberId),
          eq(groupTripMembers.agencyId, agencyId),
        ));
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// ── DELETE — remove member ────────────────────────────────────────────────────
export async function DELETE(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role } = await verifyAuth(req);
    assertRole(role, [...ROLES_AGENT_UP]);
    const { id: groupTripId, memberId } = params;

    const [trip] = await db.select({ id: groupTrips.id, status: groupTrips.status })
      .from(groupTrips)
      .where(and(eq(groupTrips.id, groupTripId), eq(groupTrips.agencyId, agencyId)));
    if (!trip) return NextResponse.json({ error: 'الرحلة غير موجودة' }, { status: 404 });
    if (trip.status === 'cancelled' || trip.status === 'completed') {
      return NextResponse.json({ error: 'لا يمكن حذف أعضاء من رحلة منتهية أو ملغاة' }, { status: 422 });
    }

    const [member] = await db.select({ id: groupTripMembers.id })
      .from(groupTripMembers)
      .where(and(
        eq(groupTripMembers.id, memberId),
        eq(groupTripMembers.groupTripId, groupTripId),
        eq(groupTripMembers.agencyId, agencyId),
      ));
    if (!member) return NextResponse.json({ error: 'العضو غير موجود' }, { status: 404 });

    await db.transaction(async (tx) => {
      const [locked] = await tx.select().from(groupTripMembers).where(and(eq(groupTripMembers.id, memberId), eq(groupTripMembers.groupTripId, groupTripId), eq(groupTripMembers.agencyId, agencyId))).for('update');
      if (!locked) throw new BusinessError('العضو غير موجود', 404);
      if (locked.bookingId) throw new BusinessError('لا يمكن حذف عضو مرتبط بمستند مالي. يبقى السجل للمراجعة', 422);
      await tx.delete(groupTripMembers)
        .where(and(
          eq(groupTripMembers.id, memberId),
          eq(groupTripMembers.agencyId, agencyId),
        ));
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
