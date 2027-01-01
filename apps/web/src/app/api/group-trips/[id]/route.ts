import { assertGroupCapacity } from '@/lib/group-capacity';
import { NextResponse } from 'next/server';
import { eq, and, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { auditLog, groupTrips, groupTripMembers } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { validateGroupInput, validateGroupPrice } from '@/lib/group-validation';

type RouteCtx = { params: { id: string } };

const VALID_STATUSES = new Set(['planning', 'open', 'closed', 'departed', 'completed', 'cancelled']);

const TERMINAL = new Set(['completed', 'cancelled']);

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  planning:  ['open', 'cancelled'],
  open:      ['closed', 'cancelled'],
  closed:    ['departed', 'cancelled'],
  departed:  ['completed'],
  completed: [],
  cancelled: [],
};

// ── GET — trip detail + member stats ─────────────────────────────────────────
export async function GET(_req: Request, { params }: RouteCtx) {
  try {
    const { agencyId } = await verifyAuth(_req);
    const { id } = params;

    const [trip] = await db.select()
      .from(groupTrips)
      .where(and(eq(groupTrips.id, id), eq(groupTrips.agencyId, agencyId)));
    if (!trip) return NextResponse.json({ error: 'الرحلة غير موجودة' }, { status: 404 });

    const [stats] = await db.select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} <> 'cancelled')::int`,
      confirmed: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} = 'confirmed')::int`,
      cancelled: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} = 'cancelled')::int`,
      visaPending: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} <> 'cancelled' AND ${groupTripMembers.visaStatus} = 'pending')::int`,
      visaApplied: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} <> 'cancelled' AND ${groupTripMembers.visaStatus} = 'applied')::int`,
      visaApproved: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} <> 'cancelled' AND ${groupTripMembers.visaStatus} IN ('approved','received'))::int`,
      visaReceived: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} <> 'cancelled' AND ${groupTripMembers.visaStatus} = 'received')::int`,
      visaRejected: sql<number>`count(*) FILTER (WHERE ${groupTripMembers.status} <> 'cancelled' AND ${groupTripMembers.visaStatus} = 'rejected')::int`,
    })
      .from(groupTripMembers)
      .where(and(
        eq(groupTripMembers.groupTripId, id),
        eq(groupTripMembers.agencyId, agencyId),
      ));

    return NextResponse.json({ trip, stats: stats ?? { total: 0, confirmed: 0, cancelled: 0, visaPending: 0, visaApplied: 0, visaApproved: 0, visaRejected: 0 } });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// ── PATCH — update trip details or status ────────────────────────────────────
export async function PATCH(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, uid } = await verifyAuth(req);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const { id } = params;

    const [existing] = await db.select()
      .from(groupTrips)
      .where(and(eq(groupTrips.id, id), eq(groupTrips.agencyId, agencyId)));
    if (!existing) return NextResponse.json({ error: 'الرحلة غير موجودة' }, { status: 404 });
    if (TERMINAL.has(existing.status)) {
      return NextResponse.json({ error: 'لا يمكن تعديل رحلة مكتملة أو ملغاة' }, { status: 422 });
    }

    const body = await req.json() as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BusinessError('بيانات المجموعة غير صالحة', 400);
    const issue = validateGroupInput({ ...body, departureDate: body.departureDate === undefined ? existing.departureDate : body.departureDate, returnDate: body.returnDate === undefined ? existing.returnDate : body.returnDate });
    if (issue) throw new BusinessError(issue, 400);
    if (!await validateGroupPrice(agencyId, Number(body.pricePerPersonHalalas ?? existing.pricePerPersonHalalas), typeof body.priceIncludesVat === 'boolean' ? body.priceIncludesVat : existing.priceIncludesVat)) throw new BusinessError('السعر أو إعداد الضريبة خارج النطاق الصالح', 400);
    const now  = new Date();

    if (body['status'] !== undefined) {
      const newStatus = body['status'] as string;
      if (!VALID_STATUSES.has(newStatus)) {
        return NextResponse.json({ error: 'حالة غير صالحة' }, { status: 400 });
      }
      const allowed = ALLOWED_TRANSITIONS[existing.status] ?? [];
      if (newStatus !== existing.status && !allowed.includes(newStatus)) {
        return NextResponse.json({ error: `لا يمكن الانتقال من '${existing.status}' إلى '${newStatus}'` }, { status: 422 });
      }
    }

    const allowedFields = new Set(['name','serviceType','departureDate','returnDate','capacity','pricePerPersonHalalas','priceIncludesVat','status','notes']);
    if (Object.keys(body).some(key => !allowedFields.has(key))) throw new BusinessError('حقول مجموعة غير مدعومة', 400);
    const patch: Record<string, unknown> = { updatedAt: now };
    for (const [k, v] of Object.entries(body)) {
      if (allowedFields.has(k)) patch[k] = v;
    }

    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(groupTrips).where(and(eq(groupTrips.id, id), eq(groupTrips.agencyId, agencyId))).for('update');
      if (!current) throw new BusinessError('الرحلة غير موجودة', 404);
      if (body.capacity != null) await assertGroupCapacity(tx, agencyId, id, Number(body.capacity), 0);
      const [saved] = await tx.update(groupTrips)
        .set(patch as Partial<typeof groupTrips.$inferInsert>)
        .where(and(eq(groupTrips.id, id), eq(groupTrips.agencyId, agencyId), eq(groupTrips.status, existing.status))).returning();
      if (!saved) throw new BusinessError('تغيّرت حالة المجموعة. أعد تحميلها.', 409);
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'group_trip',
        resourceId: saved.id, after: { nameAr: saved.name, status: saved.status, pricePerPersonHalalas: saved.pricePerPersonHalalas, priceIncludesVat: saved.priceIncludesVat, serviceType: saved.serviceType },
      });
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError)  return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// ── DELETE — cancel trip ──────────────────────────────────────────────────────
export async function DELETE(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, uid } = await verifyAuth(req);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const { id } = params;

    const [existing] = await db.select()
      .from(groupTrips)
      .where(and(eq(groupTrips.id, id), eq(groupTrips.agencyId, agencyId)));
    if (!existing) return NextResponse.json({ error: 'الرحلة غير موجودة' }, { status: 404 });
    if (existing.status === 'cancelled') {
      return NextResponse.json({ error: 'الرحلة ملغاة بالفعل' }, { status: 400 });
    }
    if (existing.status === 'completed') {
      return NextResponse.json({ error: 'لا يمكن إلغاء رحلة مكتملة' }, { status: 422 });
    }

    await db.transaction(async (tx) => {
      const [cancelled] = await tx.update(groupTrips)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(groupTrips.id, id), eq(groupTrips.agencyId, agencyId), eq(groupTrips.status, existing.status))).returning();
      if (!cancelled) throw new BusinessError('تغيّرت حالة الرحلة. أعد تحميلها.', 409);
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'cancel', resource: 'group_trip',
        resourceId: id, before: { status: existing.status }, after: { nameAr: cancelled.name, status: cancelled.status },
      });
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError)  return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
