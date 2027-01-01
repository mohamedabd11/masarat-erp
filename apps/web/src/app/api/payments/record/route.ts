
import { todayIsoDate } from '@/lib/report-dates';
import { reservePaymentReference } from '@/lib/payment-reference';
import { treasuryAccount, moveFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { invoiceOutstanding, invoiceSettlementStatus } from '@/lib/invoice-presentation';
import { auditLog, invoices, payments, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { acknowledge, deliveryUser } from '@/lib/posting-delivery';
import { postOnce } from '@/lib/post-once';
import { collect, lockReceivable } from '@/lib/collection';
import { getNextReceiptNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { buildCustomerReceiptLines } from '@/lib/payment-journal';

interface PaymentRecordBody {
  bankAccountId?: string;
  bookingId?:    string;
  invoiceId:     string;
  amountHalalas: number;
  paymentMethod: 'cash' | 'bank_transfer' | 'card' | 'online';
  reference?:    string;
  notes?:        string;
  idempotencyKey?: string;
}

const VALID_PAYMENT_METHODS = new Set<PaymentRecordBody['paymentMethod']>([
  'cash', 'bank_transfer', 'card', 'online',
]);

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const ack = await acknowledge(request, agencyId, uid, 'processPayment');
    if (ack) return ack;

    const body = await request.json() as PaymentRecordBody;
    const { bookingId, invoiceId, amountHalalas, paymentMethod, reference, notes } = body;

    if (typeof invoiceId !== 'string' || !invoiceId.trim()) {
      return NextResponse.json({ error: 'invoiceId مطلوب' }, { status: 400 });
    }
    if (!Number.isSafeInteger(amountHalalas) || amountHalalas <= 0) {
      return NextResponse.json({ error: 'مبلغ الدفعة غير صالح' }, { status: 400 });
    }
    if (!VALID_PAYMENT_METHODS.has(paymentMethod)) {
      return NextResponse.json({ error: 'طريقة الدفع غير صالحة' }, { status: 400 });
    }

    const { result, delivery } = await postOnce(agencyId, 'processPayment', body, async tx => {
      const reservedReference = await reservePaymentReference(tx, agencyId, paymentMethod, reference);
      const now = new Date();
      const year = Number(todayIsoDate(now).slice(0, 4));
      const today = todayIsoDate(now);
      await assertPeriodOpen(agencyId, today, tx);
      const invoice = await lockReceivable(tx, agencyId, invoiceId);
      if (bookingId && invoice.bookingId !== bookingId) throw new BusinessError('الفاتورة لا تنتمي لهذا الحجز', 400);
      const updated = await collect(tx, invoice, amountHalalas, now);

      const treasury = await treasuryAccount(tx, agencyId, paymentMethod, body.bankAccountId);
      const paymentId     = crypto.randomUUID();
      await moveFunds(tx, treasury, amountHalalas, today, 'payment', paymentId, 'تحصيل فاتورة');
      const receiptNumber = await getNextReceiptNumber(agencyId, year, tx);
      const jeNumber      = await getNextJournalNumber(agencyId, year, tx);
      const jeId          = crypto.randomUUID();

      await tx.insert(payments).values({
        id:            paymentId,
        agencyId,
        invoiceId,
        bookingId:     invoice.bookingId ?? null,
        customerId:    invoice.customerId ?? null,
        customerName:  invoice.buyerNameAr ?? '',
        amountHalalas,
        method:        paymentMethod,
        reference:     reservedReference,
        voucherNumber: receiptNumber,
        date:          today,
        notes:         notes ?? null,
        journalEntryId: jeId,
        createdBy:     uid,
      });

      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNumber,
        date:               today,
        descriptionAr:      `استلام دفعة — ${invoice.invoiceNumber} — ${receiptNumber}`,
        source:             'payment',
        sourceId:           paymentId,
        reference:          reservedReference,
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

      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'payment', resourceId: paymentId,
        after: { invoiceNumber: invoice.invoiceNumber, voucherNumber: receiptNumber, amountHalalas, reference: reservedReference, date: today, method: paymentMethod },
        metadata: { invoiceNumber: invoice.invoiceNumber, voucherNumber: receiptNumber, reference: reservedReference, journalEntryId: jeId },
      });
      return {
        paymentId, receiptNumber,
        remainingDueHalalas: updated.totalHalalas - updated.paidHalalas - updated.creditedHalalas,
        invoiceStatus: invoiceSettlementStatus(updated),
      };
    }, deliveryUser(request, uid));

    if (delivery?.recovered) {
      // The receipt is immutable. Its original balance may already have
      // changed through later collections, credits or refunds.
      const [currentInvoice] = await readForAgency(agencyId, tx => tx.select({
        type: invoices.type, status: invoices.status, totalHalalas: invoices.totalHalalas,
        paidHalalas: invoices.paidHalalas, creditedHalalas: invoices.creditedHalalas,
        cancelledHalalas: invoices.cancelledHalalas,
      }).from(invoices).where(and(eq(invoices.id, invoiceId), eq(invoices.agencyId, agencyId))));
      if (!currentInvoice) throw new BusinessError('تعذّر مطابقة رصيد الفاتورة مع السند السابق', 409);
      return NextResponse.json({ success: true, ...delivery, ...result, currentInvoice,
        remainingDueHalalas: invoiceOutstanding(currentInvoice),
        invoiceStatus: invoiceSettlementStatus(currentInvoice),
      });
    }
    return NextResponse.json({ success: true, ...delivery, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(JSON.stringify({ event: 'process_payment_failed' }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
