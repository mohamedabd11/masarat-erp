
import { todayIsoDate } from '@/lib/report-dates';
import { reservePaymentReference } from '@/lib/payment-reference';
import { planSettlement, planSettlementGap } from '@/lib/plan-settlement';
import { treasuryAccount, moveFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { eq, and, inArray } from 'drizzle-orm';
import { payments, paymentPlans, paymentPlanInstallments, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { postOnce } from '@/lib/post-once';
import { collect, lockReceivable } from '@/lib/collection';
import { getNextReceiptNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { buildCustomerReceiptLines } from '@/lib/payment-journal';

type RouteCtx = { params: { id: string; installmentId: string } };

export async function POST(req: Request, { params }: RouteCtx) {
  try {
    const { uid, agencyId, role } = await verifyAuth(req);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const { id: bookingId, installmentId } = params;

    const body = await req.json() as Record<string, unknown>;
    const paymentMethod = body['paymentMethod'] as string | undefined;
    if (!paymentMethod || !['cash', 'bank_transfer', 'card', 'online'].includes(paymentMethod)) {
      return NextResponse.json({ error: 'طريقة الدفع يجب أن تكون: cash | bank_transfer | card | online' }, { status: 400 });
    }
    // Idempotency key is server-derived per installment — clients may NOT override
    // it. A client-supplied key would let the same installment be paid twice by
    // sending a fresh key on each retry, bypassing the per-installment guard.
    const idempKey = `inst-pay-${installmentId}`;

    const operation = {
      bookingId, installmentId, paymentMethod, bankAccountId: body['bankAccountId'], reference: body['reference'], notes: body['notes'],
      idempotencyKey: idempKey,
    };
    const { result } = await postOnce(agencyId, 'installmentPay', operation, async tx => {
      const reference = await reservePaymentReference(tx, agencyId, paymentMethod, operation.reference);
      const today = todayIsoDate();
      await assertPeriodOpen(agencyId, today, tx);

      const [installment] = await tx.select()
        .from(paymentPlanInstallments)
        .where(and(
          eq(paymentPlanInstallments.id, installmentId),
          eq(paymentPlanInstallments.agencyId, agencyId),
          eq(paymentPlanInstallments.bookingId, bookingId),
        ));
      if (!installment) throw new BusinessError('القسط غير موجود', 404);
      if (!['pending', 'overdue'].includes(installment.status)) {
        throw new BusinessError('هذا القسط غير قابل للدفع', 422);
      }

      const invoice = await lockReceivable(tx, agencyId, installment.invoiceId);
      if (invoice.bookingId !== bookingId) throw new BusinessError('الفاتورة لا تنتمي لهذا الحجز', 422);
      const [plan] = await tx.select({ status: paymentPlans.status, total: paymentPlans.totalAmountHalalas }).from(paymentPlans)
        .where(and(
          eq(paymentPlans.id, installment.planId), eq(paymentPlans.agencyId, agencyId),
          eq(paymentPlans.bookingId, bookingId), eq(paymentPlans.invoiceId, invoice.id),
        )).for('update');
      if (!plan) throw new BusinessError('خطة الأقساط غير موجودة', 404);
      if (plan.status !== 'active') throw new BusinessError('خطة الأقساط غير نشطة', 422);

      const obligations = await tx.select().from(paymentPlanInstallments).where(and(
        eq(paymentPlanInstallments.planId,installment.planId), eq(paymentPlanInstallments.agencyId,agencyId),
        eq(paymentPlanInstallments.bookingId,bookingId),
      ));
      const due = invoice.totalHalalas - invoice.paidHalalas - invoice.creditedHalalas;
      if (planSettlementGap(plan.total,due,obligations)) throw new BusinessError('عُكست تسوية سابقة بعد دفع قسط. راجع رصيد الفاتورة وسدده من الفاتورة مباشرة', 422);
      const amountHalalas = planSettlement(plan.total,due,obligations).find(item => item.id === installmentId)?.collectibleHalalas ?? 0;
      if (amountHalalas <= 0) throw new BusinessError('سُوّي هذا القسط من دفعات أو إشعارات الفاتورة. حدّث الخطة', 422);
      const now = new Date();
      const updatedInv = await collect(tx, invoice, amountHalalas, now);
      const year         = Number(todayIsoDate(now).slice(0, 4));
      const treasury = await treasuryAccount(tx, agencyId, paymentMethod, operation.bankAccountId);
      const paymentId     = crypto.randomUUID();
      await moveFunds(tx, treasury, amountHalalas, today, 'payment', paymentId, 'تحصيل قسط');
      const receiptNumber = await getNextReceiptNumber(agencyId, year, tx);
      const jeNumber      = await getNextJournalNumber(agencyId, year, tx);
      const jeId          = crypto.randomUUID();

      await tx.insert(payments).values({
        id:            paymentId,
        agencyId,
        invoiceId:     invoice.id,
        bookingId,
        customerId:    invoice.customerId ?? null,
        customerName:  invoice.buyerNameAr ?? '',
        amountHalalas,
        method:        paymentMethod as 'cash' | 'bank_transfer' | 'card' | 'online',
        reference,
        voucherNumber: receiptNumber,
        date:          today,
        notes:         (body['notes'] as string | undefined)?.trim() || null,
        journalEntryId: jeId,
        createdBy:     uid,
      });

      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNumber,
        date:               today,
        descriptionAr:      `دفعة قسط #${installment.installmentNumber} — ${invoice.invoiceNumber} — ${receiptNumber}`,
        source:             'payment',
        sourceId:           paymentId,
        reference,
        isPosted:           true,
        totalDebitHalalas:  amountHalalas,
        totalCreditHalalas: amountHalalas,
        createdBy:          uid,
      });

      await tx.insert(journalLines).values(
        buildCustomerReceiptLines(amountHalalas, paymentMethod).map((l, i) => ({
          id: crypto.randomUUID(), entryId: jeId, agencyId,
          accountCode: l.code, accountNameAr: l.ar, accountNameEn: l.en,
          debitHalalas: l.dr, creditHalalas: l.cr, sortOrder: i + 1,
        })),
      );

      // Guard on status != 'paid' so a concurrent request (or retry that slipped
      // past the read-check at step 1) cannot flip an already-paid installment a
      // second time. 0 rows → another request won the race → abort.
      const flipped = await tx.update(paymentPlanInstallments)
        .set({ status: 'paid', paidAt: now, paymentId, updatedAt: now })
        .where(and(
          eq(paymentPlanInstallments.id, installmentId),
          eq(paymentPlanInstallments.agencyId, agencyId),
          eq(paymentPlanInstallments.bookingId, bookingId),
          inArray(paymentPlanInstallments.status, ['pending', 'overdue']),
        ))
        .returning({ id: paymentPlanInstallments.id });
      if (flipped.length === 0) {
        throw new BusinessError('هذا القسط مدفوع بالفعل', 409);
      }

      // After our update the current installment is paid; check remaining
      const allPaidNow = (await tx.select({ id: paymentPlanInstallments.id, status: paymentPlanInstallments.status })
        .from(paymentPlanInstallments)
        .where(and(
          eq(paymentPlanInstallments.planId, installment.planId),
          eq(paymentPlanInstallments.agencyId, agencyId),
        ))).every((r) => r.status === 'paid' || r.id === installmentId);

      if (allPaidNow) {
        await tx.update(paymentPlans)
          .set({ status: 'completed', updatedAt: now })
          .where(and(eq(paymentPlans.id, installment.planId), eq(paymentPlans.agencyId, agencyId)));
      }

      return {
        paymentId,
        receiptNumber,
        remainingDueHalalas: updatedInv.totalHalalas - updatedInv.paidHalalas - updatedInv.creditedHalalas,
      };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError)  return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'installment_pay_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
