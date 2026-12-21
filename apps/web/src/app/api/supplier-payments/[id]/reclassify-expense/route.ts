import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP, verifyAuth } from '@/lib/api-auth';
import { withAgencyContext } from '@/lib/db-context';
import { GL } from '@/lib/gl-accounts';
import { dateInTimeZone } from '@/lib/hr-validation';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { auditLog, journalEntries, journalLines, supplierPayments } from '@/lib/schema';
import { canReclassifyExpense, findVoucherReclassification, VOUCHER_RECLASSIFICATION } from '@/lib/voucher-reclassification';

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as { reason?: unknown };
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length < 5 || reason.length > 500) throw new BusinessError('أدخل سبب التصحيح ومرجع التحقق من المصروف');
    return await withAgencyContext(agencyId, async tx => {
      const [payment] = await tx.select().from(supplierPayments)
        .where(and(eq(supplierPayments.id, params.id), eq(supplierPayments.agencyId, agencyId))).for('update');
      if (!payment) throw new BusinessError('السند غير موجود', 404);
      const prior = await findVoucherReclassification(tx, agencyId, payment.id);
      if (prior) return NextResponse.json({ ...prior, replayed: true });
      const [original] = payment.journalEntryId ? await tx.select({ id: journalEntries.id, number: journalEntries.entryNumber })
        .from(journalEntries).where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.id, payment.journalEntryId),
          eq(journalEntries.source, 'payment'), eq(journalEntries.sourceId, payment.id), eq(journalEntries.isPosted, true))) : [];
      const lines = original ? await tx.select().from(journalLines)
        .where(and(eq(journalLines.agencyId, agencyId), eq(journalLines.entryId, original.id))) : [];
      if (!original || !canReclassifyExpense(payment, lines)) throw new BusinessError('السند لا يطابق شروط تصحيح مصروف صُنّف على الموردين', 422);
      const date = dateInTimeZone();
      await assertPeriodOpen(agencyId, date, tx);
      const entryNumber = await getNextJournalNumber(agencyId, Number(date.slice(0, 4)), tx);
      const id = crypto.randomUUID();
      const { amountHalalas } = payment;
      await tx.insert(journalEntries).values({
        id, agencyId, entryNumber, date, source: VOUCHER_RECLASSIFICATION, sourceId: payment.id,
        reference: payment.voucherNumber, descriptionAr: 'تصحيح تصنيف سند صرف ' + (payment.voucherNumber ?? original.number),
        isPosted: true, createdBy: uid, totalDebitHalalas: amountHalalas, totalCreditHalalas: amountHalalas,
      });
      await tx.insert(journalLines).values([GL.operatingExpenses, GL.payableSupplier].map((account, index) => ({
        id: crypto.randomUUID(), agencyId, entryId: id, accountCode: account.code, accountNameAr: account.ar, accountNameEn: account.en,
        debitHalalas: index === 0 ? amountHalalas : 0, creditHalalas: index === 1 ? amountHalalas : 0,
        sortOrder: index + 1, description: reason,
      })));
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'reclassify', resource: 'supplier_payment', resourceId: payment.id,
        before: { voucherNumber: payment.voucherNumber, journalNumber: original.number, accountCode: GL.payableSupplier.code },
        after: { voucherNumber: payment.voucherNumber, journalNumber: entryNumber, accountCode: GL.operatingExpenses.code, reason },
      });
      return NextResponse.json({ id, entryNumber, date, replayed: false });
    });
  } catch (err) {
    return handleApiError(err, 'voucher_expense_reclassification_failed');
  }
}
