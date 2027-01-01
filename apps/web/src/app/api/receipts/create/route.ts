
import { todayIsoDate } from '@/lib/report-dates';
import { reservePaymentReference } from '@/lib/payment-reference';
import { treasuryAccount, moveFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { receiptVouchers, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { getNextReceiptNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { auditLog } from '@/lib/schema';
import { checkRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { postOnce } from '@/lib/post-once';
import { collect, lockReceivable } from '@/lib/collection';
import { GL } from '@/lib/gl-accounts';

interface StandaloneReceiptBody {
  bankAccountId?: string;
  customerNameAr:  string;
  customerNameEn?: string;
  customerPhone?:  string;
  amountHalalas:   number;
  paymentMethod:   string;
  description?:    string;
  reference?:      string;
  notes?:          string;
  // When supplied, the receipt settles an outstanding invoice (Dr cash / Cr 1120 AR)
  // and updates that invoice's paid amount/status. When omitted, the receipt is a
  // future deposit credited to 2300 Customer Deposits.
  invoiceId?:      string;
  idempotencyKey?: string;
}

const METHOD_ACCOUNT: Record<string, { code: string; ar: string; en: string }> = {
  cash:          GL.cash,
  bank_transfer: GL.bank,
  card:          GL.posCard,
  online:        GL.posCard,
};
const AC_DEPOSITS   = GL.customerDeposits;
const AC_RECEIVABLE = GL.receivable;
const VALID_PAYMENT_METHODS = new Set(Object.keys(METHOD_ACCOUNT));

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const rl = await checkRateLimit(`${agencyId}:${getClientIp(request)}`, 'financial');
    if (!rl.success) {
      return NextResponse.json(
        { error: 'تجاوزت الحد المسموح به من الطلبات. حاول مرة أخرى بعد دقيقة.' },
        { status: 429, headers: rateLimitHeaders(rl) },
      );
    }

    const body = await request.json() as StandaloneReceiptBody;
    const { customerNameAr, amountHalalas, paymentMethod, description, invoiceId } = body;

    if (typeof customerNameAr !== 'string' || !customerNameAr.trim() || !paymentMethod ||
        (invoiceId != null && (typeof invoiceId !== 'string' || !invoiceId.trim()))) {
      return NextResponse.json({ error: 'بيانات مطلوبة ناقصة' }, { status: 400 });
    }
    if (!Number.isSafeInteger(amountHalalas) || amountHalalas <= 0) {
      return NextResponse.json({ error: 'مبلغ الدفعة غير صالح' }, { status: 400 });
    }
    if (!VALID_PAYMENT_METHODS.has(paymentMethod)) {
      return NextResponse.json({ error: 'طريقة الدفع غير صالحة' }, { status: 400 });
    }

    const { result } = await postOnce(agencyId, 'createReceipt', body, async tx => {
      const reference = await reservePaymentReference(tx, agencyId, paymentMethod, body.reference);
      const now   = new Date();
      const year  = Number(todayIsoDate(now).slice(0, 4));
      const today = todayIsoDate(now);

      await assertPeriodOpen(agencyId, today, tx);

      const inv = invoiceId ? await lockReceivable(tx, agencyId, invoiceId) : null;
      if (inv) await collect(tx, inv, amountHalalas, now);
      const creditAc = inv ? AC_RECEIVABLE : AC_DEPOSITS;
      const receiptCustomerName = inv?.buyerNameAr || customerNameAr;
      const treasury = await treasuryAccount(tx, agencyId, paymentMethod, body.bankAccountId);
      const voucherId     = crypto.randomUUID();
      await moveFunds(tx, treasury, amountHalalas, today, 'receipt', voucherId, 'سند قبض');
      const voucherNumber = await getNextReceiptNumber(agencyId, year, tx);
      const jeNumber      = await getNextJournalNumber(agencyId, year, tx);
      const jeId          = crypto.randomUUID();
      const paymentAc     = METHOD_ACCOUNT[paymentMethod]!;

      await tx.insert(receiptVouchers).values({
        id:           voucherId,
        agencyId,
        voucherNumber,
        customerId:   inv?.customerId ?? null,
        customerName: receiptCustomerName,
        amountHalalas,
        method:       paymentMethod,
        description:  description ?? null,
        bookingId:    inv?.bookingId ?? null,
        invoiceId:    invoiceId ?? null,
        date:         today,
        journalEntryId: jeId,
        createdBy:    uid,
      });

      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNumber,
        date:               today,
        descriptionAr:      `سند قبض ${voucherNumber} — ${receiptCustomerName}`,
        source:             'receipt',
        sourceId:           voucherId,
        reference,
        isPosted:           true,
        totalDebitHalalas:  amountHalalas,
        totalCreditHalalas: amountHalalas,
        createdBy:          uid,
      });

      await tx.insert(journalLines).values([
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: paymentAc.code, accountNameAr: paymentAc.ar, accountNameEn: paymentAc.en, debitHalalas: amountHalalas, creditHalalas: 0, sortOrder: 1 },
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: creditAc.code, accountNameAr: creditAc.ar, accountNameEn: creditAc.en, debitHalalas: 0, creditHalalas: amountHalalas, sortOrder: 2 },
      ]);

      await tx.insert(auditLog).values({ id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'receipt_voucher', resourceId: voucherId,
        after: { voucherNumber, amountHalalas, paymentMethod, customerNameAr, reference }, metadata: { voucherNumber, reference },
      });
      return { id: voucherId, voucherNumber };
    });

;

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(JSON.stringify({ event: 'receipt_create_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
