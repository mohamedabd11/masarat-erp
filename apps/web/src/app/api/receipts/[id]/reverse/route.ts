
import { todayIsoDate } from '@/lib/report-dates';
import { reverseFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { eq, and, sql } from 'drizzle-orm';
import { lockReceipt, reverseInvoiceAllocation } from '@/lib/collection';
import { db } from '@/lib/db';
import { receiptVouchers, bookings, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ADMIN_ONLY } from '@/lib/api-auth';
import { getNextReceiptNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { GL } from '@/lib/gl-accounts';

const METHOD_ACCOUNT: Record<string, { code: string; ar: string; en: string }> = {
  cash:          GL.cash,
  bank_transfer: GL.bank,
  card:          GL.posCard,
  online:        GL.posCard,
};

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    const { reason } = await request.json() as { reason?: string };

    const result = await db.transaction(async (tx) => {
      const orig = await lockReceipt(tx, agencyId, params.id);

      const now   = new Date();
      const year  = Number(todayIsoDate(now).slice(0, 4));
      const today = todayIsoDate(now);

      await assertPeriodOpen(agencyId, today, tx);

      const { amountHalalas, method, customerName, voucherNumber } = orig;
      const paymentAc  = METHOD_ACCOUNT[method] ?? METHOD_ACCOUNT['cash']!;

      const customerDebitLines = await reverseInvoiceAllocation(tx, agencyId, orig, now);

      const reversalId = crypto.randomUUID();
      await reverseFunds(tx, agencyId, 'receipt', orig.id, reversalId, today, amountHalalas);
      const revNumber  = await getNextReceiptNumber(agencyId, year, tx);
      const jeNumber   = await getNextJournalNumber(agencyId, year, tx);
      const jeId       = crypto.randomUUID();

      await tx.insert(receiptVouchers).values({
        id:               reversalId,
        agencyId,
        voucherNumber:    revNumber,
        customerName:     customerName,
        amountHalalas,
        method,
        description:      reason ? `عكس سند قبض ${voucherNumber} — ${reason}` : `عكس سند قبض ${voucherNumber}`,
        date:             today,
        journalEntryId:   jeId,
        isRefund:         'true',
        originalVoucherId: params.id,
        createdBy:        uid,
      });

      // Reversal journal: credit cash/bank (money goes out), debit the customer
      // deposit first and then AR for any newly reopened invoice balance.
      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNumber,
        date:               today,
        descriptionAr:      `عكس سند قبض ${voucherNumber} — ${customerName ?? ''}`,
        source:             'receipt',
        sourceId:           reversalId,
        isPosted:           true,
        totalDebitHalalas:  amountHalalas,
        totalCreditHalalas: amountHalalas,
        createdBy:          uid,
      });

      await tx.insert(journalLines).values([
        ...customerDebitLines.map((line, index) => ({
          id: crypto.randomUUID(), entryId: jeId, agencyId,
          accountCode: line.code, accountNameAr: line.ar, accountNameEn: line.en,
          debitHalalas: line.amount, creditHalalas: 0, sortOrder: index + 1,
        })),
        {
          id: crypto.randomUUID(), entryId: jeId, agencyId,
          accountCode: paymentAc.code, accountNameAr: paymentAc.ar, accountNameEn: paymentAc.en,
          debitHalalas: 0, creditHalalas: amountHalalas, sortOrder: customerDebitLines.length + 1,
        },
      ]);

      // Sync booking.paidHalalas if this receipt was linked to a booking
      if (orig.bookingId) {
        await tx.update(bookings)
          .set({
            paidHalalas: sql`GREATEST(0, ${bookings.paidHalalas} - ${amountHalalas})`,
            updatedAt: now,
          })
          .where(and(eq(bookings.id, orig.bookingId), eq(bookings.agencyId, agencyId)));
      }

      return { reversalId, voucherNumber: revNumber };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'receipt_reverse_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
