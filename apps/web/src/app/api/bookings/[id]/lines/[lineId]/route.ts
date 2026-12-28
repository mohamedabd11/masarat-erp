import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { auditLog, bookings, bookingLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { lockBookingForLineChange, syncBookingTotalsFromLines } from '@/lib/booking-financials';
import { lockActiveSupplier, parseSupplierId } from '@/lib/supplier-link';
import { bookingVisibility, presentBookingData } from '@/lib/booking-visibility';
import { userHasFeature } from '@/lib/user-permissions';

type RouteCtx = { params: { id: string; lineId: string } };

const VALID_OP_STATUSES = new Set(['pending', 'confirmed', 'ticketed', 'issued', 'cancelled']);

export async function PATCH(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, uid, permissions } = await verifyAuth(req);
    const { id: bookingId, lineId } = params;

    const body = await req.json() as Record<string, unknown>;
    const action = body['action'] as string | undefined;

    // ── Cancel action (manager+ required) ────────────────────────────────
    if (action === 'cancel') {
      assertRole(role, [...ROLES_MANAGER_UP]);
      const reason = body['reason'];
      if (reason !== undefined && (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500)) {
        throw new BusinessError('سبب الإلغاء غير صالح');
      }

      await db.transaction(async (tx) => {
        await lockBookingForLineChange(tx, bookingId, agencyId, 'cancel');
        const now = new Date();
        const [changed] = await tx.update(bookingLines)
          .set({ status: 'cancelled', operationalStatus: 'cancelled', cancelledAt: now, updatedAt: now })
          .where(and(eq(bookingLines.id, lineId), eq(bookingLines.bookingId, bookingId),
            eq(bookingLines.agencyId, agencyId), eq(bookingLines.status, 'active'),
            eq(bookingLines.isLegacy, false)))
          .returning({ id: bookingLines.id });
        if (!changed) {
          const [line] = await tx.select({ isLegacy: bookingLines.isLegacy }).from(bookingLines)
            .where(and(eq(bookingLines.id, lineId), eq(bookingLines.bookingId, bookingId),
              eq(bookingLines.agencyId, agencyId)));
          if (!line) throw new BusinessError('سطر الحجز غير موجود', 404);
          throw new BusinessError(line.isLegacy ? 'لا يمكن تعديل السطور التاريخية' : 'السطر ليس نشطاً ولا يمكن إلغاؤه', 400);
        }
        await syncBookingTotalsFromLines(bookingId, agencyId, tx);
        await tx.insert(auditLog).values({
          id: crypto.randomUUID(), agencyId, userId: uid, action: 'cancel', resource: 'booking_line', resourceId: lineId,
          before: { status: 'active' }, after: { status: 'cancelled', bookingId, reason: reason?.trim() },
        });
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'linkSupplier') {
      assertRole(role, [...ROLES_AGENT_UP]);
      if (!userHasFeature(role, permissions ?? null, 'suppliers') && !userHasFeature(role, permissions ?? null, 'supplier_payments')) throw new BusinessError('ليس لديك صلاحية لربط الموردين', 403);
      const supplierId = parseSupplierId(body['supplierId']);
      if (!supplierId) throw new BusinessError('اختر مورداً من سجل الموردين', 422);
      const line = await db.transaction(async tx => {
        await lockBookingForLineChange(tx, bookingId, agencyId, 'supplier');
        const supplier = await lockActiveSupplier(tx, agencyId, supplierId);
        const [updated] = await tx.update(bookingLines)
          .set({ supplierId, supplierName: supplier.nameAr, updatedAt: new Date() })
          .where(and(eq(bookingLines.id, lineId), eq(bookingLines.bookingId, bookingId),
            eq(bookingLines.agencyId, agencyId), eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false)))
          .returning();
        if (!updated) throw new BusinessError('بند الحجز النشط غير موجود', 404);
        await tx.insert(auditLog).values({
          id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'booking_line', resourceId: lineId,
          after: { bookingId, supplierId, supplierName: supplier.nameAr },
        });
        return updated;
      });
      return NextResponse.json({ line: presentBookingData(line, bookingVisibility(role, permissions)) });
    }

    const [booking] = await db.select({ id: bookings.id, status: bookings.status })
      .from(bookings)
      .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));
    if (!booking) return NextResponse.json({ error: 'الحجز غير موجود' }, { status: 404 });

    const [line] = await db.select()
      .from(bookingLines)
      .where(and(
        eq(bookingLines.id, lineId),
        eq(bookingLines.bookingId, bookingId),
        eq(bookingLines.agencyId, agencyId),
      ));
    if (!line) return NextResponse.json({ error: 'سطر الحجز غير موجود' }, { status: 404 });
    if (line.isLegacy) return NextResponse.json({ error: 'لا يمكن تعديل السطور التاريخية' }, { status: 400 });

    // ── Field updates (agent+ required) ──────────────────────────────────
    assertRole(role, [...ROLES_AGENT_UP]);

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    let hasUpdate = false;

    const opStatus = body['operationalStatus'] as string | undefined;
    if (opStatus !== undefined) {
      if (booking.status === 'completed' || booking.status === 'cancelled') throw new BusinessError('لا يمكن تغيير التنفيذ لحجز مكتمل أو ملغى', 422);
      if (!VALID_OP_STATUSES.has(opStatus)) {
        return NextResponse.json({ error: 'operationalStatus غير صالح. القيم المقبولة: pending|confirmed|ticketed|issued|cancelled' }, { status: 400 });
      }
      updates['operationalStatus'] = opStatus;
      hasUpdate = true;
    }

    if (body['notes'] !== undefined) {
      updates['notes'] = (body['notes'] as string)?.trim() || null;
      hasUpdate = true;
    }
    if (body['pnrReference'] !== undefined) {
      updates['pnrReference'] = (body['pnrReference'] as string)?.trim() || null;
      hasUpdate = true;
    }
    if (body['voucherNumber'] !== undefined) {
      updates['voucherNumber'] = (body['voucherNumber'] as string)?.trim() || null;
      hasUpdate = true;
    }

    if (!hasUpdate) {
      return NextResponse.json({ error: 'لا توجد حقول للتحديث' }, { status: 400 });
    }

    const [updated] = await db.transaction(async (tx) => {
      const [current] = await tx.select({status:bookings.status}).from(bookings).where(and(eq(bookings.id,bookingId),eq(bookings.agencyId,agencyId))).for('update');
      if (opStatus !== undefined && (!current || ['completed','cancelled'].includes(current.status))) throw new BusinessError('لا يمكن تغيير التنفيذ لحجز مكتمل أو ملغى',422);
      return tx.update(bookingLines)
      .set(updates)
      .where(and(
        eq(bookingLines.id, lineId),
        eq(bookingLines.bookingId, bookingId),
        eq(bookingLines.agencyId, agencyId),
      ))
      .returning();
    });

    return NextResponse.json({ line: presentBookingData(updated, bookingVisibility(role, permissions)) });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError)  return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'booking_line_patch_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
