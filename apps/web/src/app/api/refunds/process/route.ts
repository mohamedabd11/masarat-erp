import { auditLog } from '@/lib/schema';

import { todayIsoDate } from '@/lib/report-dates';
import { createHash } from 'node:crypto';
import { reversalBasis } from '@/lib/recognition-reversal';
import { treasuryAccount, moveFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { eq, and, sql } from 'drizzle-orm';
import { invoices, bookings, payments, journalEntries, journalLines, bookingLines, paymentPlans } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { acknowledge, deliveryUser, refundReceipt } from '@/lib/posting-delivery';
import { postOnce } from '@/lib/post-once';
import { getNextInvoiceNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { buildRefundJournalLines } from '@/lib/refund-journal';
import { adjustmentRate, buildRefundDocument, reversalItems } from '@/lib/refund-document';
import { validateRefundPolicy } from '@/lib/refund-policy';
import { buildZatcaInvoiceRecord } from '@/lib/zatca-einvoice';
import { reverseSupplierCosts } from '@/lib/supplier-control';
import { GL } from '@/lib/gl-accounts';

interface RefundBody {
  bankAccountId?: string;
  bookingId:              string;
  originalInvoiceId:      string;
  refundAmountHalalas:    number;
  cancellationFeeHalalas: number;
  reason:                 string;
  /**
   * Total invoiced value being cancelled (VAT-inclusive). Optional; defaults to
   * `refundAmount + cancellationFee`. Pass a larger value to also void the
   * still-open (unpaid) AR for the cancelled portion.
   */
  cancelledTotalHalalas?: number;
  /** Snapshot when the refund form opened. Older keyed clients can omit it. */
  expectedCancelledHalalas?: number;
  idempotencyKey?:        string;
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const ack = await acknowledge(request, agencyId, uid, 'processRefund');
    if (ack) return ack;

    const body = await request.json() as RefundBody;
    const { bookingId, originalInvoiceId, refundAmountHalalas, cancellationFeeHalalas, reason } = body;

    if (!bookingId || !originalInvoiceId || !reason) {
      return NextResponse.json({ error: 'بيانات مطلوبة ناقصة' }, { status: 400 });
    }
    if (!Number.isSafeInteger(refundAmountHalalas) || refundAmountHalalas < 0) {
      return NextResponse.json({ error: 'مبلغ الاسترداد غير صالح' }, { status: 400 });
    }
    if (!Number.isSafeInteger(cancellationFeeHalalas) || cancellationFeeHalalas < 0) {
      return NextResponse.json({ error: 'رسوم الإلغاء غير صالحة' }, { status: 400 });
    }
    // At least one of the two must be positive — a 0/0 request would otherwise
    // create an empty credit note and a zero-amount payment record.
    if (refundAmountHalalas + cancellationFeeHalalas <= 0) {
      return NextResponse.json({ error: 'يجب أن يكون مبلغ الاسترداد أو رسوم الإلغاء أكبر من صفر' }, { status: 400 });
    }
    // Optional cancelled-total: if supplied, it must cover at least the cash
    // returned + retained fee (otherwise the unwound AR would be negative).
    if (body.cancelledTotalHalalas !== undefined &&
        (!Number.isSafeInteger(body.cancelledTotalHalalas) ||
         body.cancelledTotalHalalas < refundAmountHalalas + cancellationFeeHalalas)) {
      return NextResponse.json({ error: 'قيمة الجزء الملغى غير صالحة' }, { status: 400 });
    }

    const expected = body.expectedCancelledHalalas;
    if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0)) {
      throw new BusinessError('رصيد الإلغاء المتوقع غير صالح', 400);
    }

    const keyDigest = createHash('sha256')
      .update(JSON.stringify([agencyId, 'processRefund', body.idempotencyKey])).digest('hex');
    const { result, delivery } = await postOnce(agencyId, 'processRefund', body, async (tx, requestHash) => {
      // Roll out only after all clients send the opening cancellation balance.
      // Retries of a completed request remain valid across the transition.
      if (expected === undefined && process.env.MASARAT_REQUIRE_REFUND_SNAPSHOT === 'true') {
        throw new BusinessError('حدّث بيانات الفاتورة قبل تنفيذ الاسترداد', 409);
      }

      // ── 1. Read ────────────────────────────────────────────────────────
      const [invoice] = await tx.select().from(invoices).where(
        and(eq(invoices.id, originalInvoiceId), eq(invoices.agencyId, agencyId)),
      );
      if (!invoice) throw new BusinessError(`الفاتورة ${originalInvoiceId} غير موجودة`, 404);
      const [booking] = await tx.select().from(bookings).where(
        and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)),
      );
      if (!booking) throw new BusinessError(`الحجز ${bookingId} غير موجود`, 404);
      if (booking.status === 'cancelled') throw new BusinessError('الحجز ملغى بالفعل', 400);

      // Read the still-active source lines once, before any cancellation cascade.
      // Besides supplier allocation, these preserve the statutory VAT rate that
      // applied when the booking was created (agency settings may later change).
      const activeLines = await tx.select().from(bookingLines).where(and(
        eq(bookingLines.bookingId, bookingId),
        eq(bookingLines.agencyId, agencyId),
        eq(bookingLines.status, 'active'),
      ));

      // ── 2. Validate ────────────────────────────────────────────────────
      const refundPolicy = validateRefundPolicy({
        bookingId,
        invoiceBookingId: invoice.bookingId,
        invoiceType: invoice.type,
        invoiceStatus: invoice.status,
        originalTotalHalalas: invoice.totalHalalas,
        paidHalalas: invoice.paidHalalas,
        creditedHalalas: invoice.creditedHalalas,
        cancelledHalalas: invoice.cancelledHalalas,
        refundAmountHalalas,
        cancellationFeeHalalas,
        requestedCancelledTotalHalalas: body.cancelledTotalHalalas,
      });

      // ── 3. Calculate refund-document amounts (credit-note invoice + ZATCA) ─
      // These describe the customer-facing refund document. The GL journal is
      // built separately in step 5 by reversing the ORIGINAL invoice's lines.
      // A partially-paid full cancellation credits the whole cancelled supply
      // (less the retained fee), not only the cash returned. The difference is
      // the open AR written off by the GL entry.
      const cancelledTotal = refundPolicy.cancelledTotalHalalas;
      const capturedVatRates = activeLines
        .filter(line => line.vatCategory === 'S' && line.vatRateBps > 0)
        .map(line => line.vatRateBps);
      const originalItems = reversalItems(invoice.items);
      const vatRateBps = invoice.isEInvoice ? adjustmentRate(originalItems, 1500, capturedVatRates) : 0;
      // Gross cancellation less the retained fee is independent of rounding.
      // Allocate VAT only after the locked counters and prior journals agree.
      const creditNoteTotal = refundPolicy.creditNoteTotalHalalas;

      // ── 4. Counters + IDs ───────────────────────────────────────────────
      const now  = new Date();
      const year = Number(todayIsoDate(now).slice(0, 4));

      const today            = todayIsoDate(now);

      // Block posting into a closed accounting period.
      await assertPeriodOpen(agencyId, today, tx);

      // Take the invoice lock before either counter, as in collections and
      // credit notes. A failed posting rolls the reservation back with it.
      // Another request may have committed since the policy check. Apply deltas
      // to the current row and recheck the remaining AR in the same UPDATE.
      // Only returned cash reduces paid. The retained fee remains collected.
      const paid = sql`${invoices.paidHalalas} - ${refundAmountHalalas}`;
      const credited = sql`${invoices.creditedHalalas} + ${creditNoteTotal}`;
      const cancelled = sql`${invoices.cancelledHalalas} + ${cancelledTotal}`;
      const [refundClaim] = await tx.update(invoices)
        .set({
          paidHalalas: paid,
          creditedHalalas: credited,
          cancelledHalalas: cancelled,
          status: sql`CASE
            WHEN ${cancelled} = ${invoices.totalHalalas} THEN 'refunded'
            WHEN ${paid} + ${credited} = ${invoices.totalHalalas} THEN 'paid'
            WHEN ${paid} > 0 OR ${credited} > 0 THEN 'partial'
            ELSE 'issued'
          END`,
          updatedAt: now,
        })
        .where(and(
          eq(invoices.id, originalInvoiceId),
          eq(invoices.agencyId, agencyId),
          // A different tab may have completed another refund after this
          // form opened. Check under the claim lock, after replay handling.
          expected === undefined ? undefined : eq(invoices.cancelledHalalas, expected),
          sql`${invoices.status} IN ('issued','partial','paid','overdue')`,
          sql`${invoices.paidHalalas} >= ${refundPolicy.claimedPaidHalalas}`,
          sql`${cancelled} <= ${invoices.totalHalalas}`,
          sql`${paid} + ${credited} <= ${invoices.totalHalalas}`,
        ))
        .returning({ status: invoices.status, recognizedAt: invoices.revenueRecognizedAt,
          supplierBase: invoices.supplierReversalBaseHalalas,
          total: invoices.totalHalalas, net: invoices.subtotalHalalas, tax: invoices.vatHalalas,
          originalEntry: invoices.journalEntryId, deferredUntil: invoices.deferredUntil,
          credited: invoices.creditedHalalas, cancelled: invoices.cancelledHalalas });
      if (!refundClaim) {
        throw new BusinessError('تعذّر تنفيذ الاسترداد — قد يكون استرداد آخر نُفّذ في نفس الوقت، حاول مجدداً', 409);
      }
      const isFullCancellation = refundClaim.status === 'refunded';

      const treasury = refundAmountHalalas > 0 ? await treasuryAccount(tx, agencyId, 'bank_transfer', body.bankAccountId) : null;
      const creditNoteNumber = await getNextInvoiceNumber(agencyId, 'creditNote', year, tx);
      const jeNumber         = await getNextJournalNumber(agencyId, year, tx);
      const creditNoteId     = crypto.randomUUID();
      const jeId             = crypto.randomUUID();
      const refundPaymentId  = crypto.randomUUID();

      // ── 5. Build the refund GL by reversing the ORIGINAL invoice's journal ─
      // Mirrors invoices/credit-note: read the original entry's lines and reverse
      // each pro-rated by `cancelledTotal`. This correctly handles mixed
      // agent+principal revenue, the real per-line COGS/AP, deferred revenue
      // (3201), and the Bank-vs-AR split for partially-paid invoices.
      const origLines = refundClaim.originalEntry
        ? await tx.select({
            accountCode:   journalLines.accountCode,
            accountNameAr: journalLines.accountNameAr,
            accountNameEn: journalLines.accountNameEn,
            debitHalalas:  journalLines.debitHalalas,
            creditHalalas: journalLines.creditHalalas,
          }).from(journalLines).where(and(eq(journalLines.entryId, refundClaim.originalEntry), eq(journalLines.agencyId, agencyId)))
        : [];

      const details = (booking.details ?? {}) as Record<string, unknown>;
      const fallbackModel: 'agent' | 'principal' =
        (details['revenueModel'] as string | undefined) === 'agent' ? 'agent' : 'principal';

      const basis = await reversalBasis(tx, agencyId, {
        id: originalInvoiceId, journalEntryId: refundClaim.originalEntry,
        revenueRecognizedAt: refundClaim.recognizedAt, deferredUntil: refundClaim.deferredUntil,
        totalHalalas: refundClaim.total, subtotalHalalas: refundClaim.net, vatHalalas: refundClaim.tax,
        creditedHalalas: refundClaim.credited - creditNoteTotal,
        cancelledHalalas: refundClaim.cancelled - cancelledTotal,
      }, origLines);
      const refundDocument = buildRefundDocument({
        history: basis.history,
        originalItems,
        originalTotalHalalas:   invoice.totalHalalas,
        originalVatHalalas:     invoice.vatHalalas,
        cancelledTotalHalalas:  cancelledTotal,
        cancellationFeeHalalas,
        isEInvoice:             invoice.isEInvoice,
        vatRateBps,
      });
      const creditNoteVat      = refundDocument.creditNoteVatHalalas;
      const creditNoteSubtotal = refundDocument.creditNoteSubtotalHalalas;

      const jLines = buildRefundJournalLines({
        ...basis,
        originalTotalHalalas:   invoice.totalHalalas,
        originalVatHalalas:     invoice.vatHalalas,
        paidHalalas:            invoice.paidHalalas,
        refundAmountHalalas,
        cancellationFeeHalalas,
        cancelledTotalHalalas:  cancelledTotal,
        isEInvoice:             invoice.isEInvoice,
        vatRateBps,
        fallback:               { revenueModel: fallbackModel, costPriceHalalas: booking.costPriceHalalas ?? 0 },
      });

      const bankOut = jLines.reduce((sum,l) => sum + (l.code === GL.bank.code ? l.cr - l.dr : 0), 0);
      if (bankOut) await moveFunds(tx, treasury, -bankOut, today, 'refund', creditNoteId, 'استرداد فاتورة');
      // ── ZATCA e-invoice record for the refund credit note (type 381) ────
      // subtotal + VAT = the credited supply value by construction;
      // never block the refund over the QR.
      let zatcaRecord: ReturnType<typeof buildZatcaInvoiceRecord> | null = null;
      if (invoice.isEInvoice && invoice.sellerVatNumber && invoice.sellerNameAr) {
        try {
          zatcaRecord = buildZatcaInvoiceRecord({
            uuid:                  crypto.randomUUID(),
            invoiceNumber:         creditNoteNumber,
            issueDateTime:         now,
            sellerNameAr:          invoice.sellerNameAr,
            sellerNameEn:          invoice.sellerNameEn,
            vatNumber:             invoice.sellerVatNumber,
            crNumber:              invoice.sellerCrNumber,
            buyerName:             invoice.buyerNameAr || invoice.buyerNameEn || 'عميل',
            buyerVatNumber:        invoice.buyerVatNumber,
            vatRatePercent:        vatRateBps / 100,
            invoiceTypeCode:       '381',
            subtotalHalalas:       creditNoteSubtotal,
            vatHalalas:            creditNoteVat,
            totalHalalas:          creditNoteTotal,
            items:                  refundDocument.items,
            originalInvoiceUuid:   invoice.zatcaUuid,
            originalInvoiceNumber: invoice.invoiceNumber,
          });
        } catch (zErr) {
          console.error(JSON.stringify({ event: 'refund_zatca_record_failed', invoiceId: creditNoteId, error: String(zErr) }));
        }
      }

      // ── 6. Write ────────────────────────────────────────────────────────
      // Credit note (stored as invoice with type='381')
      await tx.insert(invoices).values({
        id:              creditNoteId,
        refundKeyDigest: keyDigest,
        refundBodyDigest: requestHash,
        agencyId,
        invoiceNumber:   creditNoteNumber,
        type:            '381',
        customerId:      invoice.customerId,
        bookingId,
        sellerNameAr:    invoice.sellerNameAr,
        sellerNameEn:    invoice.sellerNameEn,
        sellerVatNumber: invoice.sellerVatNumber,
        buyerNameAr:     invoice.buyerNameAr,
        buyerNameEn:     invoice.buyerNameEn,
        buyerVatNumber:  invoice.buyerVatNumber,
        subtotalHalalas: creditNoteSubtotal,
        vatHalalas:      creditNoteVat,
        totalHalalas:    creditNoteTotal,
        paidHalalas:     creditNoteTotal,
        items:           refundDocument.items ?? null,
        issueDate:       today,
        status:          'issued',
        isEInvoice:      invoice.isEInvoice,
        journalEntryId:  jeId,
        originalInvoiceId,
        zatcaUuid:       zatcaRecord?.uuid ?? crypto.randomUUID(),
        zatcaQr:         zatcaRecord?.qr ?? null,
        createdBy:       uid,
        notes:           reason,
      });

      // Refund payment record
      await tx.insert(payments).values({
        id:            refundPaymentId,
        agencyId,
        invoiceId:     originalInvoiceId,
        bookingId,
        customerId:    invoice.customerId ?? null,
        customerName:  invoice.buyerNameAr ?? '',
        amountHalalas: -refundAmountHalalas,
        method:        'bank_transfer',
        voucherNumber: creditNoteNumber,
        date:          today,
        journalEntryId: jeId,
        createdBy:     uid,
        notes:         reason,
      });

      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNumber,
        date:               today,
        descriptionAr:      cancellationFeeHalalas > 0
          ? `مذكرة دائنة ${creditNoteNumber} - استرداد ${refundAmountHalalas / 100} ر.س ورسوم إلغاء ${cancellationFeeHalalas / 100} ر.س`
          : `مذكرة دائنة ${creditNoteNumber} - استرداد`,
        source:             'receipt',
        sourceId:           creditNoteId,
        isPosted:           true,
        totalDebitHalalas:  jLines.reduce((s, l) => s + l.dr, 0),
        totalCreditHalalas: jLines.reduce((s, l) => s + l.cr, 0),
        createdBy:          uid,
      });

      for (let i = 0; i < jLines.length; i++) {
        const l = jLines[i]!;
        await tx.insert(journalLines).values({
          id: crypto.randomUUID(), entryId: jeId, agencyId,
          accountCode: l.code, accountNameAr: l.ar, accountNameEn: l.en,
          debitHalalas: l.dr, creditHalalas: l.cr, sortOrder: i + 1,
        });
      }

      const apReversal = jLines
        .filter((line) => line.code === GL.payableSupplier.code)
        .reduce((sum, line) => sum + line.dr, 0);
      await reverseSupplierCosts(tx, agencyId, bookingId, originalInvoiceId, apReversal, now, 'note',
        refundClaim.supplierBase);

      // Sync booking.paidHalalas to reflect the refund
      if (isFullCancellation) {
        // Full refund → cancel booking + zero out paid amount
        await tx.update(bookings)
          .set({ status: 'cancelled', paidHalalas: 0, updatedAt: now })
          .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));

        // Cascade to booking_lines — keeps the financial source-of-truth
        // consistent (no 'active' line items survive under a cancelled booking;
        // see booking-financials.ts and invoices/create's status='active' filter).
        await tx.update(bookingLines)
          .set({ status: 'cancelled', cancelledAt: now, updatedAt: now })
          .where(and(
            eq(bookingLines.bookingId, bookingId),
            eq(bookingLines.agencyId, agencyId),
            eq(bookingLines.status, 'active'),
          ));

        // Cancel any active payment plan — prevents orphaned pending installments
        await tx.update(paymentPlans)
          .set({ status: 'cancelled', updatedAt: now })
          .where(and(
            eq(paymentPlans.bookingId, bookingId),
            eq(paymentPlans.agencyId, agencyId),
            eq(paymentPlans.status, 'active'),
          ));
      } else {
        // Partial refund → remove only cash returned. The retained fee stays
        // collected and the booking remains active.
        await tx.update(bookings)
          .set({
            paidHalalas: sql`GREATEST(0, ${bookings.paidHalalas} - ${refundAmountHalalas})`,
            updatedAt: now,
          })
          .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));
      }

      await tx.insert(auditLog).values({ id: crypto.randomUUID(), agencyId, userId: uid, action: 'refund', resource: 'invoice', resourceId: originalInvoiceId,
        after: { invoiceNumber: invoice.invoiceNumber, voucherNumber: creditNoteNumber, amountHalalas: refundAmountHalalas, date: today },
        metadata: { invoiceNumber: invoice.invoiceNumber, voucherNumber: creditNoteNumber, creditNoteNumber },
      });
      return { creditNoteId, creditNoteNumber, refundAmountHalalas, cancellationFeeHalalas };
    }, deliveryUser(request, uid), async (tx, requestHash) => {
      // Check the permanent 381 note after acquiring the key, even when
      // another refund is awaiting acknowledgement in this operator's slot.
      const [previous] = await tx.select({
        id: invoices.id, number: invoices.invoiceNumber, type: invoices.type,
        original: invoices.originalInvoiceId, digest: invoices.refundBodyDigest, creator: invoices.createdBy,
      }).from(invoices).where(and(eq(invoices.agencyId, agencyId), eq(invoices.refundKeyDigest, keyDigest)));
      if (!previous) return;
      if (!previous.creator || previous.creator !== uid || previous.type !== '381' ||
          previous.original !== originalInvoiceId || previous.digest !== requestHash) {
        throw new BusinessError('تعذّر مطابقة الاسترداد. راجع المستند الأصلي قبل المتابعة', 409);
      }
      return {
        result: { creditNoteId: previous.id, creditNoteNumber: previous.number,
          refundAmountHalalas, cancellationFeeHalalas },
        delivery: await refundReceipt(tx, agencyId, uid, body, previous.id),
      };
    });

    return NextResponse.json({ success: true, ...delivery, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(JSON.stringify({ event: 'process_refund_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
