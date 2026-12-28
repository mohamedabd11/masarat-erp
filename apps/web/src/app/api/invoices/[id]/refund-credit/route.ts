
import { todayIsoDate } from '@/lib/report-dates';
import { and, eq, sql } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP, verifyAuth } from '@/lib/api-auth';
import { GL } from '@/lib/gl-accounts';
import { getNextJournalNumber, getNextReceiptNumber } from '@/lib/invoice-counter';
import { refundableCustomerCredit } from '@/lib/invoice-presentation';
import { assertPeriodOpen } from '@/lib/period-lock';
import { postOnce } from '@/lib/post-once';
import { auditLog, bookings, invoices, journalEntries, journalLines, payments, receiptVouchers } from '@/lib/schema';
import { moveFunds, treasuryAccount } from '@/lib/treasury';

interface RequestBody {
  amountHalalas: number;
  expectedCreditHalalas: number;
  method: 'cash' | 'bank_transfer';
  bankAccountId?: string;
  reason: string;
  idempotencyKey: string;
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const body = await request.json() as RequestBody | null;
    if (!body || !Number.isSafeInteger(body.amountHalalas) || body.amountHalalas <= 0 ||
        !Number.isSafeInteger(body.expectedCreditHalalas) || body.expectedCreditHalalas < body.amountHalalas ||
        (body.method !== 'cash' && body.method !== 'bank_transfer') ||
        typeof body.reason !== 'string' || !body.reason.trim() || body.reason.trim().length > 500) {
      throw new BusinessError('أدخل مبلغاً وطريقة رد وسبباً صالحاً للاسترداد');
    }

    const { amountHalalas: amount, expectedCreditHalalas, method, bankAccountId, idempotencyKey } = body;
    const reason = body.reason.trim();
    const invoiceId = params.id;
    const posting = { invoiceId, amount, expectedCreditHalalas, method, bankAccountId, reason, uid, idempotencyKey };
    const { result } = await postOnce(agencyId, 'invoiceCreditRefund', posting, async tx => {
      const [invoice] = await tx.select().from(invoices)
        .where(and(eq(invoices.agencyId, agencyId), eq(invoices.id, invoiceId))).for('update');
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);

      const available = refundableCustomerCredit(invoice);
      if (available !== expectedCreditHalalas) throw new BusinessError('تغيّر الرصيد الدائن. حدّث الفاتورة وراجع المبلغ', 409);
      if (amount > available) throw new BusinessError('المبلغ يتجاوز الرصيد الدائن المتاح للاسترداد', 409);

      const now = new Date();
      const date = todayIsoDate(now);
      const year = Number(date.slice(0, 4));
      await assertPeriodOpen(agencyId, date, tx);
      const treasury = await treasuryAccount(tx, agencyId, method, bankAccountId);
      const voucherId = crypto.randomUUID();
      const journalEntryId = crypto.randomUUID();
      const voucherNumber = await getNextReceiptNumber(agencyId, year, tx);
      const entryNumber = await getNextJournalNumber(agencyId, year, tx);
      const description = `رد رصيد دائن للفاتورة ${invoice.invoiceNumber} — ${reason}`;
      const paidHalalas = invoice.paidHalalas - amount;

      // The existing credit note already reversed revenue and VAT. This post
      // uses the customer deposit liability and records only the money returned.
      await tx.update(invoices).set({ paidHalalas, updatedAt: now })
        .where(and(eq(invoices.agencyId, agencyId), eq(invoices.id, invoiceId)));
      if (invoice.bookingId) {
        await tx.update(bookings)
          .set({ paidHalalas: sql`greatest(0, ${bookings.paidHalalas} - ${amount})`, updatedAt: now })
          .where(and(eq(bookings.agencyId, agencyId), eq(bookings.id, invoice.bookingId)));
      }

      const common = {
        agencyId, invoiceId, bookingId: invoice.bookingId, customerId: invoice.customerId,
        customerName: invoice.buyerNameAr ?? invoice.buyerNameEn,
        voucherNumber, method, date, journalEntryId, createdBy: uid,
      };
      await tx.insert(receiptVouchers).values({ ...common, id: voucherId, amountHalalas: amount, description, isRefund: 'true' });
      await tx.insert(payments).values({ ...common, id: crypto.randomUUID(), amountHalalas: -amount, notes: reason });
      await tx.insert(journalEntries).values({
        id: journalEntryId, agencyId, entryNumber, date, descriptionAr: description, reference: voucherNumber,
        source: 'receipt', sourceId: voucherId, isPosted: true, createdBy: uid,
        totalDebitHalalas: amount, totalCreditHalalas: amount,
      });
      const payoutAccount = method === 'cash' ? GL.cash : GL.bank;
      await tx.insert(journalLines).values([
        { account: GL.customerDeposits, debitHalalas: amount, creditHalalas: 0 },
        { account: payoutAccount, debitHalalas: 0, creditHalalas: amount },
      ].map(({ account, debitHalalas, creditHalalas }, index) => ({
        id: crypto.randomUUID(), agencyId, entryId: journalEntryId, accountCode: account.code,
        accountNameAr: account.ar, accountNameEn: account.en, debitHalalas, creditHalalas, sortOrder: index + 1,
      })));
      await moveFunds(tx, treasury, -amount, date, 'refund', voucherId, description, voucherNumber);
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'refund', resource: 'invoice', resourceId: invoiceId,
        before: { paidHalalas: invoice.paidHalalas }, after: { paidHalalas, voucherNumber, invoiceNumber: invoice.invoiceNumber, amountHalalas: amount, method, date, reference: voucherNumber },
        metadata: { invoiceNumber: invoice.invoiceNumber, voucherNumber, reference: voucherNumber },
      });
      return { voucherId, voucherNumber, paidHalalas, refundableCreditHalalas: available - amount };
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error, 'invoice_credit_refund_failed');
  }
}
