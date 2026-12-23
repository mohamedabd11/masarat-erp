
import { todayIsoDate } from '@/lib/report-dates';
import { NextResponse } from 'next/server';
import { eq, and, inArray, desc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bookings, invoices, paymentPlans, paymentPlanInstallments } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { generateInstallmentSchedule } from '@/lib/payment-plans';
import { planSettlement, planSettlementGap } from '@/lib/plan-settlement';
import { readForAgency } from '@/lib/db-context';
import { userHasFeature } from '@/lib/user-permissions';

type RouteCtx = { params: { id: string } };

// ── GET — get active plan + installments for a booking ───────────────────────
export async function GET(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(req);
    if (!userHasFeature(role, permissions ?? null, 'invoices')) throw new BusinessError('ليس لديك صلاحية لعرض خطة التحصيل', 403);
    return await readForAgency(agencyId, async db => {
      const bookingId = params.id;

      const [booking] = await db.select({ id: bookings.id })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));
      if (!booking) return NextResponse.json({ error: 'الحجز غير موجود' }, { status: 404 });

      const [plan] = await db.select()
        .from(paymentPlans)
        .where(and(
          eq(paymentPlans.bookingId, bookingId),
          eq(paymentPlans.agencyId, agencyId),
          inArray(paymentPlans.status, ['active', 'completed']),
        ))
        .orderBy(desc(paymentPlans.createdAt))
        .limit(1);

      if (!plan) return NextResponse.json({ plan: null, installments: [] });

      const installments = await db.select()
        .from(paymentPlanInstallments)
        .where(and(
          eq(paymentPlanInstallments.planId, plan.id),
          eq(paymentPlanInstallments.agencyId, agencyId),
        ))
        .orderBy(paymentPlanInstallments.installmentNumber);

      const [invoice] = await db.select({ total: invoices.totalHalalas, paid: invoices.paidHalalas,
        credited: invoices.creditedHalalas, status: invoices.status }).from(invoices)
        .where(and(eq(invoices.id, plan.invoiceId), eq(invoices.agencyId, agencyId), eq(invoices.bookingId, bookingId)));
      if (!invoice) throw new BusinessError('فاتورة خطة الأقساط غير موجودة', 409);
      const remainingHalalas = Math.max(0, invoice.total - invoice.paid - invoice.credited);
      const settled = remainingHalalas === 0;
      // Read the actual settlement from every collection channel. This is a
      // presentation of the linked invoice, never a second payment or journal.
      return NextResponse.json({
        plan: { ...plan, status: settled ? 'completed' : plan.status, remainingHalalas, invoicePaidHalalas: invoice.paid, invoiceCreditedHalalas: invoice.credited,
          settlementGapHalalas: planSettlementGap(plan.totalAmountHalalas,remainingHalalas,installments) },
        installments: planSettlement(plan.totalAmountHalalas,remainingHalalas,installments).map(item => ({
          ...item, originalAmountHalalas: item.amountHalalas,
          amountHalalas: item.status === 'paid' || item.collectibleHalalas === 0 ? item.amountHalalas : item.collectibleHalalas,
          status: item.status !== 'paid' && item.collectibleHalalas === 0 ? 'settled' : item.status,
        })),
      });
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// ── POST — create a new payment plan ────────────────────────────────────────
export async function POST(req: Request, { params }: RouteCtx) {
  try {
    const { uid, agencyId, role, permissions } = await verifyAuth(req);
    assertRole(role, [...ROLES_MANAGER_UP]);
    if (!userHasFeature(role, permissions ?? null, 'invoices')) throw new BusinessError('ليس لديك صلاحية لإدارة خطة التحصيل', 403);
    const bookingId = params.id;

    const body = await req.json() as Record<string, unknown>;
    const numInstallments = Number(body['numInstallments']);
    if (!Number.isInteger(numInstallments) || numInstallments < 2 || numInstallments > 24) {
      return NextResponse.json({ error: 'عدد الأقساط يجب أن يكون بين 2 و 24' }, { status: 400 });
    }

    const firstDueDate = (body['firstDueDate'] as string | undefined)?.trim();
    if (!firstDueDate || !isIsoDateOnly(firstDueDate)) {
      return NextResponse.json({ error: 'تاريخ أول قسط مطلوب بصيغة YYYY-MM-DD' }, { status: 400 });
    }
    const today = todayIsoDate();
    if (firstDueDate < today) {
      return NextResponse.json({ error: 'تاريخ أول قسط يجب أن يكون اليوم أو في المستقبل' }, { status: 400 });
    }

    const now    = new Date();
    const planId = crypto.randomUUID();

    const [plan] = await db.transaction(async (tx) => {
      const [booking] = await tx.select({ id: bookings.id, status: bookings.status })
        .from(bookings)
        .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));
      if (!booking) throw new BusinessError('الحجز غير موجود', 404);
      if (booking.status === 'cancelled') {
        throw new BusinessError('لا يمكن إنشاء خطة أقساط لحجز ملغى', 400);
      }

      // Serialize with invoice-native plan creation before checking for an active plan.
      const [invoice] = await tx.select({
        id: invoices.id,
        totalHalalas: invoices.totalHalalas,
        paidHalalas: invoices.paidHalalas,
        creditedHalalas: invoices.creditedHalalas,
      })
        .from(invoices)
        .where(and(
          eq(invoices.bookingId, bookingId),
          eq(invoices.agencyId, agencyId),
          inArray(invoices.type, ['380', '388']),
          inArray(invoices.status, ['issued', 'partial', 'overdue']),
        ))
        .limit(1).for('update');
      if (!invoice) {
        throw new BusinessError('يجب إصدار الفاتورة أولاً قبل إنشاء خطة الأقساط', 400);
      }

      const remainingHalalas = invoice.totalHalalas - invoice.paidHalalas - invoice.creditedHalalas;
      if (remainingHalalas <= 0) {
        throw new BusinessError('الفاتورة مدفوعة بالكامل — لا حاجة لخطة أقساط', 400);
      }

      // One active plan per booking
      const [existingPlan] = await tx.select({ id: paymentPlans.id })
        .from(paymentPlans)
        .where(and(
          eq(paymentPlans.bookingId, bookingId),
          eq(paymentPlans.agencyId, agencyId),
          eq(paymentPlans.status, 'active'),
        ))
        .limit(1).for('update');
      if (existingPlan) {
        throw new BusinessError('يوجد بالفعل خطة أقساط نشطة لهذا الحجز', 409);
      }

      if (remainingHalalas < numInstallments) throw new BusinessError('المتبقي لا يكفي لإنشاء أقساط موجبة', 400);
      const schedule = generateInstallmentSchedule(remainingHalalas, numInstallments, firstDueDate);
      const [created] = await tx.insert(paymentPlans).values({
        id:                 planId,
        agencyId,
        bookingId,
        invoiceId:          invoice.id,
        totalAmountHalalas: remainingHalalas,
        numInstallments,
        notes:              (body['notes'] as string | undefined)?.trim() || null,
        status:             'active',
        createdBy:          uid,
        createdAt:          now,
        updatedAt:          now,
      }).returning();

      await tx.insert(paymentPlanInstallments).values(
        schedule.map((s) => ({
          id:                crypto.randomUUID(),
          agencyId,
          planId,
          bookingId,
          invoiceId:         invoice.id,
          installmentNumber: s.installmentNumber,
          dueDate:           s.dueDate,
          amountHalalas:     s.amountHalalas,
          status:            'pending' as const,
          createdAt:         now,
          updatedAt:         now,
        })),
      );

      return [created];
    });

    const installments = await db.select()
      .from(paymentPlanInstallments)
      .where(and(eq(paymentPlanInstallments.planId, planId), eq(paymentPlanInstallments.agencyId, agencyId)))
      .orderBy(paymentPlanInstallments.installmentNumber);

    return NextResponse.json({ plan, installments }, { status: 201 });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError)  return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'payment_plan_create_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

function isIsoDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
}

// ── DELETE — cancel the active plan ─────────────────────────────────────────
export async function DELETE(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(req);
    assertRole(role, [...ROLES_MANAGER_UP]);
    if (!userHasFeature(role, permissions ?? null, 'invoices')) throw new BusinessError('ليس لديك صلاحية لإدارة خطة التحصيل', 403);
    const bookingId = params.id;

    const [plan] = await db.select({ id: paymentPlans.id })
      .from(paymentPlans)
      .where(and(
        eq(paymentPlans.bookingId, bookingId),
        eq(paymentPlans.agencyId, agencyId),
        eq(paymentPlans.status, 'active'),
      ))
      .limit(1);
    if (!plan) return NextResponse.json({ error: 'لا توجد خطة أقساط نشطة لهذا الحجز' }, { status: 404 });

    await db.transaction(async (tx) => {
      const [cancelled] = await tx.update(paymentPlans)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(paymentPlans.id, plan.id), eq(paymentPlans.agencyId, agencyId), eq(paymentPlans.status, 'active')))
        .returning({ id: paymentPlans.id });
      if (!cancelled) throw new BusinessError('تغيّرت حالة خطة الأقساط', 409);
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError)  return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
