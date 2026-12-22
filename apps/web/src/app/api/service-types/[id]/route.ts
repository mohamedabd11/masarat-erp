import { NextResponse } from 'next/server';
import { validateServiceFields } from '@/lib/profile-validation';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { auditLog, serviceTypes, bookings } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId } = await verifyAuth(request);
    const [row] = await db.select().from(serviceTypes)
      .where(and(eq(serviceTypes.id, params.id), eq(serviceTypes.agencyId, agencyId)));
    if (!row) return NextResponse.json({ error: 'نوع الخدمة غير موجود' }, { status: 404 });
    return NextResponse.json({ serviceType: row });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const body = await request.json() as Record<string, unknown>;
    const issue = validateServiceFields(body);
    if (issue) return NextResponse.json({ error: issue }, { status: 422 });
    for (const key of ['nameAr','nameEn']) if (typeof body[key] === 'string') body[key] = body[key].trim();
    // Allowlist editable columns only — never spread the raw body, which would
    // let a caller rewrite agencyId/id and move the row to another tenant.
    const ALLOWED = ['nameAr', 'nameEn', 'icon', 'revenueMode', 'vatRate', 'isTaxable', 'isActive'] as const;
    const patch: Record<string, unknown> = {};
    for (const k of ALLOWED) if (k in body) patch[k] = body[k];
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: 'لا توجد حقول قابلة للتعديل' }, { status: 400 });
    }
    const updated = await db.transaction(async (tx) => {
      const [saved] = await tx.update(serviceTypes).set(patch as Partial<typeof serviceTypes.$inferInsert>)
        .where(and(eq(serviceTypes.id, params.id), eq(serviceTypes.agencyId, agencyId))).returning();
      if (!saved) return false;
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'service_type',
        resourceId: saved.id, after: { nameAr: saved.nameAr, isActive: saved.isActive },
      });
      return true;
    });
    if (!updated) return NextResponse.json({ error: 'نوع الخدمة غير موجود' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);

    await db.transaction(async (tx) => {
      const [existing] = await tx.select({ id: serviceTypes.id }).from(serviceTypes)
        .where(and(eq(serviceTypes.id, params.id), eq(serviceTypes.agencyId, agencyId))).for('update');
      if (!existing) throw new BusinessError('نوع الخدمة غير موجود', 404);
      const [usedByBooking] = await tx.select({ id: bookings.id }).from(bookings)
        .where(and(eq(bookings.customTypeId, params.id), eq(bookings.agencyId, agencyId))).limit(1);
      if (usedByBooking) throw new BusinessError('لا يمكن حذف نوع الخدمة لأنه مستخدم في حجز واحد أو أكثر', 422);
      const [deleted] = await tx.delete(serviceTypes).where(and(eq(serviceTypes.id, params.id), eq(serviceTypes.agencyId, agencyId))).returning();
      if (!deleted) return;
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'delete', resource: 'service_type',
        resourceId: deleted.id, before: { nameAr: deleted.nameAr },
      });
    });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
