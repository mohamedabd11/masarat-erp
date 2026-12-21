import { GL } from './gl-accounts';
import { and, eq, sql } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import type { Tx } from './db';
import { bookings, invoices, receiptVouchers, type Invoice, type ReceiptVoucher } from './schema';

// Lock order for collection: existing voucher, invoice, then counters.
// Cancellation and reversal also serialize on the underlying document.
export async function lockReceivable(tx: Tx, agencyId: string, invoiceId: string) {
  const [invoice] = await tx.select().from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.agencyId, agencyId))).for('update');
  if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
  if (!['380', '388', '383'].includes(invoice.type) ||
      !['issued', 'partial', 'overdue'].includes(invoice.status)) {
    throw new BusinessError('لا يمكن تسجيل دفعة على مستند غير قابل للتحصيل', 422);
  }
  return invoice;
}

export async function collect(tx: Tx, invoice: Invoice, amount: number, now: Date) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new BusinessError('مبلغ التحصيل غير صالح', 400);
  const { id, agencyId, bookingId } = invoice;
  const due = invoice.totalHalalas - invoice.paidHalalas - invoice.creditedHalalas;
  if (amount > due) throw new BusinessError(`المبلغ (${amount / 100} ر.س) يتجاوز المستحق (${due / 100} ر.س)`, 400);
  const [updated] = await tx.update(invoices).set({
    paidHalalas: sql`${invoices.paidHalalas} + ${amount}`,
    status: sql`CASE WHEN ${invoices.paidHalalas} + ${amount} + ${invoices.creditedHalalas} = ${invoices.totalHalalas}
      THEN 'paid' ELSE 'partial' END`,
    updatedAt: now,
  }).where(and(
    eq(invoices.id, id), eq(invoices.agencyId, agencyId),
    sql`${invoices.type} IN ('380', '388', '383')`,
    sql`${invoices.status} IN ('issued', 'partial', 'overdue')`,
    sql`${invoices.totalHalalas} - ${invoices.paidHalalas} - ${invoices.creditedHalalas} >= ${amount}`,
  )).returning({
    paidHalalas: invoices.paidHalalas, creditedHalalas: invoices.creditedHalalas,
    totalHalalas: invoices.totalHalalas, status: invoices.status,
  });
  if (!updated) throw new BusinessError('تغيّر رصيد الفاتورة أثناء التحصيل', 409);

  if (bookingId) {
    const [booking] = await tx.update(bookings)
      .set({ paidHalalas: sql`${bookings.paidHalalas} + ${amount}`, updatedAt: now })
      .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId), sql`${bookings.status} <> 'cancelled'`))
      .returning({ id: bookings.id });
    if (!booking) throw new BusinessError('الحجز ملغى أو غير متاح للتحصيل', 422);
  }
  return updated;
}

export async function lockReceipt(tx: Tx, agencyId: string, id: string) {
  const [voucher] = await tx.select().from(receiptVouchers)
    .where(and(eq(receiptVouchers.id, id), eq(receiptVouchers.agencyId, agencyId))).for('update');
  if (!voucher) throw new BusinessError('سند القبض غير موجود', 404);
  if (voucher.id.startsWith('cq-') && voucher.method === 'check') {
    throw new BusinessError('تُعكس حركة الشيك من سجل الشيكات فقط', 409);
  }
  if (voucher.isRefund === 'true' || voucher.originalVoucherId) throw new BusinessError('سند استرداد غير قابل للاستخدام', 400);
  if (!Number.isSafeInteger(voucher.amountHalalas) || voucher.amountHalalas <= 0) {
    throw new BusinessError('مبلغ سند القبض غير صالح', 400);
  }
  // Separate statement after the row lock so a waiting transaction can see a
  // reversal that committed while it waited, even for an unlinked deposit.
  const [reversal] = await tx.select({ id: receiptVouchers.id }).from(receiptVouchers)
    .where(and(eq(receiptVouchers.originalVoucherId, id), eq(receiptVouchers.agencyId, agencyId))).limit(1);
  if (reversal) throw new BusinessError('تم عكس سند القبض هذا مسبقاً', 409);
  return voucher;
}

export async function reverseInvoiceAllocation(tx: Tx, agencyId: string, orig: ReceiptVoucher, now: Date) {
  const { amountHalalas } = orig;
  // Claim the invoice balance before writing the reversal. When a credit note
  // has already turned part of the customer's payment into a deposit, return
  // that deposit first and reopen AR only for the rest. This keeps the GL and
  // invoice subledger equal after any payment/credit/reversal sequence.
  let customerDebitLines: Array<{ code: string; ar: string; en: string; amount: number }> = [
    { ...GL.customerDeposits, amount: amountHalalas },
  ];
  if (orig.invoiceId) {
    const [updatedInvoice] = await tx.update(invoices)
      .set({
        paidHalalas: sql`${invoices.paidHalalas} - ${amountHalalas}`,
        status: sql`CASE
          WHEN ${invoices.creditedHalalas} >= ${invoices.totalHalalas} THEN 'credit_noted'
          WHEN ${invoices.paidHalalas} - ${amountHalalas} + ${invoices.creditedHalalas} >= ${invoices.totalHalalas} THEN 'paid'
          WHEN ${invoices.paidHalalas} - ${amountHalalas} <= 0 AND ${invoices.creditedHalalas} = 0 THEN 'issued'
          ELSE 'partial'
        END`,
        updatedAt: now,
      })
      .where(and(
        eq(invoices.id, orig.invoiceId),
        eq(invoices.agencyId, agencyId),
        sql`${invoices.status} IN ('paid', 'partial', 'credit_noted', 'issued', 'overdue')`,
        sql`${invoices.paidHalalas} >= ${amountHalalas}`,
      ))
      .returning({
        id: invoices.id,
        totalHalalas: invoices.totalHalalas,
        paidHalalas: invoices.paidHalalas,
        creditedHalalas: invoices.creditedHalalas,
      });
    if (!updatedInvoice) {
      throw new BusinessError('تعذّر عكس السند — حالة الفاتورة أو رصيدها تغير، راجعها ثم حاول مجدداً', 409);
    }

    const depositsBefore = Math.max(
      0,
      updatedInvoice.paidHalalas + amountHalalas + updatedInvoice.creditedHalalas - updatedInvoice.totalHalalas,
    );
    const depositsAfter = Math.max(
      0,
      updatedInvoice.paidHalalas + updatedInvoice.creditedHalalas - updatedInvoice.totalHalalas,
    );
    const depositDebit = Math.min(amountHalalas, depositsBefore - depositsAfter);
    const receivableDebit = amountHalalas - depositDebit;
    customerDebitLines = [
      ...(depositDebit > 0 ? [{ ...GL.customerDeposits, amount: depositDebit }] : []),
      ...(receivableDebit > 0 ? [{ ...GL.receivable, amount: receivableDebit }] : []),
    ];
  }
  return customerDebitLines;
}
