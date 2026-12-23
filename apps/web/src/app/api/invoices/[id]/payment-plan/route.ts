import { NextResponse } from 'next/server';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { verifyAuth, assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { invoices, paymentPlans, paymentPlanInstallments } from '@/lib/schema';
import { generateInstallmentSchedule } from '@/lib/payment-plans';
import { planSettlement, planSettlementGap } from '@/lib/plan-settlement';
import { todayIsoDate } from '@/lib/report-dates';
import { isIsoDate } from '@/lib/hr-validation';

type Context = { params: { id: string } };
export async function GET(request: Request, { params }: Context) {
  try {
    const { agencyId } = await verifyAuth(request);
    return await readForAgency(agencyId, async tx => {
      const [invoice] = await tx.select().from(invoices).where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId)));
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      const [plan] = await tx.select().from(paymentPlans).where(and(eq(paymentPlans.agencyId, agencyId), eq(paymentPlans.invoiceId, params.id), inArray(paymentPlans.status, ['active', 'completed'])))
        .orderBy(desc(paymentPlans.createdAt)).limit(1);
      if (!plan) return NextResponse.json({ plan: null, installments: [] });
      const installments = await tx.select().from(paymentPlanInstallments).where(and(eq(paymentPlanInstallments.agencyId, agencyId), eq(paymentPlanInstallments.planId, plan.id))).orderBy(paymentPlanInstallments.installmentNumber);
      const due = Math.max(0, invoice.totalHalalas - invoice.paidHalalas - invoice.creditedHalalas);
      return NextResponse.json({
        plan: { ...plan, status: due === 0 ? 'completed' : plan.status, remainingHalalas: due, invoicePaidHalalas: invoice.paidHalalas, invoiceCreditedHalalas: invoice.creditedHalalas, settlementGapHalalas: planSettlementGap(plan.totalAmountHalalas, due, installments) },
        installments: planSettlement(plan.totalAmountHalalas, due, installments).map(item => ({
          ...item, originalAmountHalalas: item.amountHalalas,
          amountHalalas: item.status === 'paid' || item.collectibleHalalas === 0 ? item.amountHalalas : item.collectibleHalalas,
          status: item.status !== 'paid' && item.collectibleHalalas === 0 ? 'settled' : item.status === 'pending' && item.dueDate < todayIsoDate() ? 'overdue' : item.status,
        })),
      });
    });
  } catch (error) { return handleApiError(error, 'invoice_plan_read_failed'); }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as Record<string, unknown> | null;
    const count = body?.numInstallments, firstDue = body?.firstDueDate;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > 24 || !isIsoDate(firstDue) || String(firstDue) < todayIsoDate()) {
      throw new BusinessError('اختر عدد أقساط من 2 إلى 24 وتاريخ بداية صالحًا من اليوم', 400);
    }
    if (body?.notes != null && (typeof body.notes !== 'string' || body.notes.length > 2000)) throw new BusinessError('ملاحظات الخطة غير صالحة', 400);
    const plan = await withAgencyContext(agencyId, async tx => {
      const [invoice] = await tx.select().from(invoices).where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId))).for('update');
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      if (!['380', '388', '383'].includes(invoice.type) || !['issued', 'partial', 'overdue'].includes(invoice.status)) throw new BusinessError('الفاتورة غير قابلة للتحصيل بخطة', 422);
      const due = invoice.totalHalalas - invoice.paidHalalas - invoice.creditedHalalas;
      if (due < count) throw new BusinessError('الرصيد المتبقي لا يغطي عدد الأقساط المختار', 422);
      const [existing] = await tx.select({ id: paymentPlans.id }).from(paymentPlans).where(and(eq(paymentPlans.agencyId, agencyId), eq(paymentPlans.invoiceId, params.id), eq(paymentPlans.status, 'active')));
      if (existing) throw new BusinessError('توجد خطة أقساط نشطة لهذه الفاتورة', 409);
      const id = crypto.randomUUID();
      const [created] = await tx.insert(paymentPlans).values({ id, agencyId, invoiceId: params.id, bookingId: invoice.bookingId, totalAmountHalalas: due, numInstallments: count, notes: typeof body?.notes === 'string' ? body.notes.trim() || null : null, createdBy: uid }).returning();
      await tx.insert(paymentPlanInstallments).values(generateInstallmentSchedule(due, count, String(firstDue)).map(item => ({
        ...item, id: crypto.randomUUID(), agencyId, planId: id, invoiceId: params.id, bookingId: invoice.bookingId,
      })));
      return created;
    });
    return NextResponse.json({ plan });
  } catch (error) { return handleApiError(error, 'invoice_plan_create_failed'); }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    await withAgencyContext(agencyId, async tx => {
      const [invoice] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId))).for('update');
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      const cancelled = await tx.update(paymentPlans).set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(paymentPlans.agencyId, agencyId), eq(paymentPlans.invoiceId, params.id), eq(paymentPlans.status, 'active'))).returning({ id: paymentPlans.id });
      if (!cancelled.length) throw new BusinessError('لا توجد خطة نشطة لهذه الفاتورة', 404);
    });
    return NextResponse.json({ success: true });
  } catch (error) { return handleApiError(error, 'invoice_plan_cancel_failed'); }
}
