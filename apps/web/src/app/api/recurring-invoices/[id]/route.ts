import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { recurringInvoices } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { logAudit } from '@/lib/audit';
import { issueRecurringInvoice } from '@/lib/recurring';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId } = await verifyAuth(request);
    const [row] = await db.select().from(recurringInvoices)
      .where(and(eq(recurringInvoices.id, params.id), eq(recurringInvoices.agencyId, agencyId)));
    if (!row) return NextResponse.json({ error: 'الفاتورة الدورية غير موجودة' }, { status: 404 });
    return NextResponse.json({ recurringInvoice: row });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const body = await request.json() as Partial<{
      title: string; isActive: boolean; endDate: string;
      dayOfMonth: number; notes: string; paymentMethod: string;
    }>;

    const [existing] = await db.select().from(recurringInvoices)
      .where(and(eq(recurringInvoices.id, params.id), eq(recurringInvoices.agencyId, agencyId)));
    if (!existing) return NextResponse.json({ error: 'الفاتورة الدورية غير موجودة' }, { status: 404 });

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    const ALLOWED = ['title', 'isActive', 'endDate', 'dayOfMonth', 'notes', 'paymentMethod'] as const;
    for (const k of ALLOWED) {
      if (body[k] !== undefined) patch[k] = body[k];
    }

    await db.transaction(async (tx) => {
      await tx.update(recurringInvoices)
        .set(patch as Partial<typeof recurringInvoices.$inferInsert>)
        .where(and(eq(recurringInvoices.id, params.id), eq(recurringInvoices.agencyId, agencyId)));
    });

    await logAudit({ agencyId, userId: uid, action: 'update', resource: 'recurring_invoice', resourceId: params.id, before: existing, after: patch });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// POST to /api/recurring-invoices/[id]?action=issue — manually trigger invoice generation
export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);

    const [recurring] = await db.select().from(recurringInvoices)
      .where(and(eq(recurringInvoices.id, params.id), eq(recurringInvoices.agencyId, agencyId)));
    if (!recurring) return NextResponse.json({ error: 'الفاتورة الدورية غير موجودة' }, { status: 404 });
    if (!recurring.isActive) return NextResponse.json({ error: 'الفاتورة الدورية معطّلة' }, { status: 422 });

    const result = await issueRecurringInvoice(recurring, new Date(), uid);
    if (!result) throw new BusinessError('لا توجد دفعة دورية مستحقة للإصدار', 409);

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'recurring_invoice_issue_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
