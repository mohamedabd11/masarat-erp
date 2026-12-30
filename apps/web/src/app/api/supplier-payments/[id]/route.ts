import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { journalEntries, journalLines, supplierPayments } from '@/lib/schema';
import { verifyAuth, ApiAuthError } from '@/lib/api-auth';
import { canReclassifyExpense, findVoucherReclassification } from '@/lib/voucher-reclassification';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId } = await verifyAuth(request);
    const [payment] = await db.select().from(supplierPayments)
      .where(and(eq(supplierPayments.id, params.id), eq(supplierPayments.agencyId, agencyId)));
    if (!payment) return NextResponse.json({ error: 'غير موجود' }, { status: 404 });
    const [entry] = payment.journalEntryId ? await db.select({
      id: journalEntries.id, entryNumber: journalEntries.entryNumber, isPosted: journalEntries.isPosted,
      source: journalEntries.source, sourceId: journalEntries.sourceId,
    }).from(journalEntries).where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.id, payment.journalEntryId))) : [];
    const journal = entry ? {
      entryNumber: entry.entryNumber,
      lines: await db.select({
        id: journalLines.id, accountCode: journalLines.accountCode,
        accountNameAr: journalLines.accountNameAr, accountNameEn: journalLines.accountNameEn,
        debitHalalas: journalLines.debitHalalas, creditHalalas: journalLines.creditHalalas,
      }).from(journalLines).where(and(eq(journalLines.agencyId, agencyId), eq(journalLines.entryId, entry.id)))
        .orderBy(journalLines.sortOrder),
    } : null;
    const [originalPayment] = payment.originalPaymentId ? await db.select({ id: supplierPayments.id, voucherNumber: supplierPayments.voucherNumber,
      reference: supplierPayments.reference }).from(supplierPayments).where(and(eq(supplierPayments.id, payment.originalPaymentId), eq(supplierPayments.agencyId, agencyId))) : [];
    const correction = await findVoucherReclassification(db, agencyId, payment.id);
    return NextResponse.json({ payment, journal, correction, originalPayment: originalPayment ?? null,
      eligibleForCorrection: !correction && !!entry?.isPosted && entry.source === 'payment' && entry.sourceId === payment.id
        && canReclassifyExpense(payment, journal?.lines ?? []),
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
