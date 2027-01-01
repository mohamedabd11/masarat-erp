import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { exchangeRates, auditLog } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { isIsoDateOnly, storedExchangeRate } from '@/lib/fx';

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as { rate?: number; buyRate?: number; sellRate?: number; effectiveDate?: string; isActive?: boolean };
    const updates: Partial<typeof exchangeRates.$inferInsert> = {};
    for (const key of ['rate', 'buyRate', 'sellRate'] as const) {
      if (body[key] === undefined) continue;
      const rate = storedExchangeRate(body[key]);
      if (rate === null) {
        return NextResponse.json({ error: 'سعر الصرف غير صالح' }, { status: 400 });
      }
      updates[key] = rate;
    }
    if (body.effectiveDate !== undefined) {
      if (!isIsoDateOnly(body.effectiveDate)) {
        return NextResponse.json({ error: 'تاريخ غير صالح' }, { status: 400 });
      }
      updates.effectiveDate = body.effectiveDate;
    }
    if (typeof body.isActive === 'boolean') updates.isActive = body.isActive;
    if (!Object.keys(updates).length) return NextResponse.json({ error: 'لا توجد حقول للتحديث' }, { status: 400 });
    const [updated] = await db.transaction(async tx => {
      const changed = await tx.update(exchangeRates).set(updates)
        .where(and(eq(exchangeRates.id, params.id), eq(exchangeRates.agencyId, agencyId)))
        .returning({ id: exchangeRates.id, rate: exchangeRates.rate, effectiveDate: exchangeRates.effectiveDate });
      if (changed.length && ['rate', 'buyRate', 'sellRate', 'effectiveDate'].some(key => key in updates)) {
        await tx.insert(auditLog).values({ id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'exchange_rate', resourceId: params.id,
          after: { source: 'manual', rate: changed[0]!.rate, effectiveDate: changed[0]!.effectiveDate } });
      }
      return changed;
    });
    if (!updated) return NextResponse.json({ error: 'سعر الصرف غير موجود' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
