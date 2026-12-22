import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bookingLines, suppliers, supplierPayments } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { validateSupplierFields } from '@/lib/profile-validation';

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const body = await request.json() as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'بيانات المورد غير صالحة' }, { status: 400 });
    const issue = validateSupplierFields(body);
    if (issue) return NextResponse.json({ error: issue }, { status: 400 });
    const now = new Date();
    // Allowlist editable fields — never spread the raw body. balanceHalalas
    // (financial, AP-driving) and agencyId/id must not be client-writable.
    const patch: Record<string, unknown> = { updatedAt: now };
    for (const k of ['nameAr', 'nameEn', 'type', 'phone', 'email', 'vatNumber', 'notes', 'isActive'] as const) {
      if (body[k] !== undefined) patch[k] = body[k];
    }
    await db.transaction(async (tx) => {
      const rows = await tx.update(suppliers).set(patch as Partial<typeof suppliers.$inferInsert>)
        .where(and(eq(suppliers.id, params.id), eq(suppliers.agencyId, agencyId))).returning({ id: suppliers.id });
      if (!rows.length) throw new BusinessError('المورد غير موجود', 404);
    });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);

    await db.transaction(async (tx) => {
      const [supplier] = await tx.select({ balanceHalalas: suppliers.balanceHalalas })
        .from(suppliers).where(and(eq(suppliers.id, params.id), eq(suppliers.agencyId, agencyId))).for('update');
      if (!supplier) throw new BusinessError('المورد غير موجود', 404);
      if (supplier.balanceHalalas !== 0) {
        throw new BusinessError('لا يمكن حذف مورد له رصيد. سوِّ الرصيد أو عطّله بدلاً من الحذف.', 422);
      }
      const [usedByPayment] = await tx.select({ id: supplierPayments.id }).from(supplierPayments)
        .where(and(eq(supplierPayments.supplierId, params.id), eq(supplierPayments.agencyId, agencyId))).limit(1);
      const [usedByBooking] = await tx.select({ id: bookingLines.id }).from(bookingLines)
        .where(and(eq(bookingLines.supplierId, params.id), eq(bookingLines.agencyId, agencyId))).limit(1);
      if (usedByPayment || usedByBooking) {
        throw new BusinessError('لا يمكن حذف المورد لوجود حجوزات أو مدفوعات مرتبطة به. قم بتعطيله بدلاً من الحذف.', 422);
      }
      await tx.delete(suppliers).where(and(eq(suppliers.id, params.id), eq(suppliers.agencyId, agencyId)));
    });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
