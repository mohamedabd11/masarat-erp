import { todayIsoDate } from '@/lib/report-dates';
import { and, eq, isNull } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import { db } from './db';
import { collect, lockReceipt, lockReceivable } from './collection';
import { GL } from './gl-accounts';
import { getNextJournalNumber } from './invoice-counter';
import { assertPeriodOpen } from './period-lock';
import { receiptVouchers, journalEntries, journalLines } from './schema';

// Both URL forms spend the same deposit. The schema supports full allocation only.
export function applyDeposit(agencyId: string, uid: string, voucherId: string, invoiceId: string, requested?: number) {
  return db.transaction(async tx => {
    const voucher = await lockReceipt(tx, agencyId, voucherId);
    if (voucher.invoiceId) throw new BusinessError('سند القبض مرتبط بفاتورة بالفعل', 409);
    const amount = voucher.amountHalalas;
    if (requested !== undefined && requested !== amount) {
      throw new BusinessError('يجب تطبيق كامل مبلغ سند القبض', 400);
    }
    const inv = await lockReceivable(tx, agencyId, invoiceId);
    if (voucher.customerId && voucher.customerId !== inv.customerId) {
      throw new BusinessError('سند القبض لا يخص عميل الفاتورة', 400);
    }
    if (voucher.bookingId && voucher.bookingId !== inv.bookingId) {
      throw new BusinessError('سند القبض لا يخص هذا الحجز', 400);
    }
    const now = new Date();
    const today = todayIsoDate(now);
    await assertPeriodOpen(agencyId, today, tx);
    const updated = await collect(tx, inv, amount, now);
    const [claimed] = await tx.update(receiptVouchers)
      .set({ invoiceId, bookingId: inv.bookingId, customerId: inv.customerId })
      .where(and(eq(receiptVouchers.id, voucher.id), eq(receiptVouchers.agencyId, agencyId), isNull(receiptVouchers.invoiceId)))
      .returning({ id: receiptVouchers.id });
    if (!claimed) throw new BusinessError('سند القبض مرتبط بفاتورة بالفعل', 409);

    const jeNumber = await getNextJournalNumber(agencyId, now.getFullYear(), tx);
    const jeId     = crypto.randomUUID();

    await tx.insert(journalEntries).values({
      id:                 jeId,
      agencyId,
      entryNumber:        jeNumber,
      date:               today,
      descriptionAr:      `تطبيق وديعة ${voucher.voucherNumber} على فاتورة ${inv.invoiceNumber}`,
      source:             'receipt',
      sourceId:           voucher.id,
      isPosted:           true,
      totalDebitHalalas:  amount,
      totalCreditHalalas: amount,
      createdBy:          uid,
    });

    await tx.insert(journalLines).values([
      { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: GL.customerDeposits.code,   accountNameAr: GL.customerDeposits.ar,   accountNameEn: GL.customerDeposits.en,   debitHalalas: amount, creditHalalas: 0,      sortOrder: 1 },
      { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: GL.receivable.code, accountNameAr: GL.receivable.ar, accountNameEn: GL.receivable.en, debitHalalas: 0,      creditHalalas: amount, sortOrder: 2 },
    ]);

    return { applyAmount: amount, newPaid: updated.paidHalalas, newStatus: updated.status, journalEntryId: jeId };
  });
}
