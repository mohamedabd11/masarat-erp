
import { todayIsoDate } from '@/lib/report-dates';
import { readInvoiceNoteRequest } from '@/lib/invoice-note-request';
import { validateStandaloneCredit } from '@/lib/note-validation';
import { reversalBasis } from '@/lib/recognition-reversal';
import { NextResponse } from 'next/server';
import { eq, and, sql } from 'drizzle-orm';
import { invoices, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { lockNoteOriginal, postInvoiceNote } from '@/lib/invoice-note';
import { logAudit } from '@/lib/audit';
import { getNextInvoiceNumber, getNextJournalNumber, type InvoiceType } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { adjustmentRate, linkedCreditItems, reversalItems, validateAggregateSupply } from '@/lib/refund-document';
import { GL } from '@/lib/gl-accounts';
import { buildZatcaInvoiceRecord, parseStoredInvoiceItems } from '@/lib/zatca-einvoice';
import { buildCreditNoteJournalLines } from '@/lib/credit-note-journal';
import { reverseSupplierCosts } from '@/lib/supplier-control';

// Fallback accounts when no original invoice GL is available
const AC_FALLBACK = {
  receivable: GL.receivable,
  revenue:    GL.revenuePrincipal,
  vatPayable: GL.vatPayable,
};

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);

    const body = await readInvoiceNoteRequest(request) as {
      originalInvoiceId?: string;
      customerId?:        string;
      buyerNameAr?:       string;
      subtotalHalalas:    number;
      vatHalalas?:        number;
      totalHalalas?:      number;
      creditAmountHalalas?: number;
      expectedCancelledHalalas?: number;
      reason:             string;
      items?:             unknown;
      notes?:             string;
      idempotencyKey?:    string;
    };

    if (typeof body?.reason !== 'string' || !body.reason.trim()) {
      return NextResponse.json({ error: 'سبب الإشعار الدائن مطلوب' }, { status: 400 });
    }
    const calculateAmounts = body.creditAmountHalalas !== undefined;
    if (calculateAmounts && (!body.originalInvoiceId || !Number.isSafeInteger(body.creditAmountHalalas) ||
        body.subtotalHalalas !== undefined || body.vatHalalas !== undefined || body.totalHalalas !== undefined ||
        body.items !== undefined || !Number.isSafeInteger(body.expectedCancelledHalalas) || body.expectedCancelledHalalas! < 0)) {
      throw new BusinessError('بيانات مبلغ الإشعار الدائن أو الفاتورة الأصلية غير صالحة', 400);
    }
    if (!calculateAmounts && (!Number.isSafeInteger(body.subtotalHalalas) || body.subtotalHalalas <= 0)) {
      return NextResponse.json({ error: 'المبلغ غير صالح' }, { status: 400 });
    }
    const requestedVat = body.vatHalalas ?? 0;
    const requestedTotal = body.creditAmountHalalas ?? body.totalHalalas ?? body.subtotalHalalas + requestedVat;
    if (!Number.isSafeInteger(requestedVat) || requestedVat < 0
        || !Number.isSafeInteger(requestedTotal) || requestedTotal <= 0) {
      return NextResponse.json({ error: 'قيمة الضريبة أو الإجمالي غير صالحة' }, { status: 400 });
    }
    if (!calculateAmounts && requestedTotal !== body.subtotalHalalas + requestedVat) {
      return NextResponse.json({
        error: 'القيد المحاسبي للإشعار الدائن غير متوازن — يجب أن يساوي الإجمالي المبلغ الخاضع للضريبة مضافاً إليه الضريبة',
      }, { status: 422 });
    }

    const { result, replayed } = await postInvoiceNote(agencyId, 'creditNote', body, async (tx) => {
      const now   = new Date();
      const year  = Number(todayIsoDate(now).slice(0, 4));
      const today = todayIsoDate(now);
      await assertPeriodOpen(agencyId, today, tx);

      let originalInvoice = await lockNoteOriginal(tx, agencyId, body);
      if (calculateAmounts && (!originalInvoice || originalInvoice.cancelledHalalas !== body.expectedCancelledHalalas)) {
        throw new BusinessError('تغيرت تسويات الفاتورة. حدّث الفاتورة قبل إصدار الإشعار', 409);
      }

      // Atomically reserve the credit against the original invoice. Keeping the
      // cumulative credited/cancelled amounts on that row closes the race where
      // two simultaneous notes both observed the same pre-credit sum.
      if (originalInvoice && body.originalInvoiceId) {
        const claimed = await tx.update(invoices)
          .set({
            creditedHalalas: sql`${invoices.creditedHalalas} + ${requestedTotal}`,
            cancelledHalalas: sql`${invoices.cancelledHalalas} + ${requestedTotal}`,
            status: sql`CASE
              WHEN ${invoices.creditedHalalas} + ${requestedTotal} >= ${invoices.totalHalalas}
                THEN 'credit_noted'
              WHEN ${invoices.paidHalalas} + ${invoices.creditedHalalas} + ${requestedTotal} >= ${invoices.totalHalalas}
                THEN 'paid'
              WHEN ${invoices.status} = 'issued' THEN 'partial'
              ELSE ${invoices.status}
            END`,
            updatedAt: now,
          })
          .where(and(
            eq(invoices.id, body.originalInvoiceId),
            eq(invoices.agencyId, agencyId),
            sql`${invoices.type} IN ('380','388')`,
            sql`${invoices.status} IN ('issued','partial','paid','overdue')`,
            sql`${invoices.creditedHalalas} + ${requestedTotal} <= ${invoices.totalHalalas}`,
            sql`${invoices.cancelledHalalas} + ${requestedTotal} <= ${invoices.totalHalalas}`,
          ))
          .returning();
        if (claimed.length === 0) {
          throw new BusinessError('إجمالي الإشعارات الدائنة يتجاوز قيمة الفاتورة الأصلية', 422);
        }
        originalInvoice = claimed[0]!;
      }

      const invNum = await getNextInvoiceNumber(agencyId, 'creditNote' as InvoiceType, year, tx);
      const jeNum  = await getNextJournalNumber(agencyId, year, tx);
      const invId  = crypto.randomUUID();
      const jeId   = crypto.randomUUID();

      const total    = requestedTotal;

      // Mirror every account in the original invoice. This preserves mixed
      // agent/principal invoices, supplier AP, COGS and deferred revenue instead
      // of forcing the whole note through one guessed revenue account.
      const originalJournalLines = originalInvoice?.journalEntryId
        ? await tx.select({
            accountCode:   journalLines.accountCode,
            accountNameAr: journalLines.accountNameAr,
            accountNameEn: journalLines.accountNameEn,
            debitHalalas:  journalLines.debitHalalas,
            creditHalalas: journalLines.creditHalalas,
          }).from(journalLines).where(and(eq(journalLines.entryId, originalInvoice.journalEntryId), eq(journalLines.agencyId, agencyId)))
        : [];

      // ── GL: reverse the original invoice's revenue (and COGS if applicable) ─
      // Standard reversal: Dr Revenue / Dr VAT Payable / Cr AR (or Customer Deposits)
      // COGS reversal (if original booked cost): Cr COGS (5000) / Dr AP (2000)

      // Reduce the customer's open AR first. Any excess credit becomes a
      // refundable customer deposit rather than a negative receivable.
      type JL = { id: string; entryId: string; agencyId: string; accountCode: string; accountNameAr: string; accountNameEn: string; debitHalalas: number; creditHalalas: number; sortOrder: number };

      // For legacy invoices without a journal, reconstruct only the default
      // revenue and VAT credits. Use the same AR/deposit split as posted sales.
      if (originalInvoice && originalJournalLines.length === 0) {
        for (const [account, amount] of [
          [AC_FALLBACK.revenue, originalInvoice.subtotalHalalas],
          [AC_FALLBACK.vatPayable, originalInvoice.vatHalalas],
        ] as const) {
          if (amount > 0) originalJournalLines.push({
            accountCode: account.code, accountNameAr: account.ar, accountNameEn: account.en,
            debitHalalas: 0, creditHalalas: amount,
          });
        }
      }

      const basis = originalInvoice ? await reversalBasis(tx, agencyId, {
        ...originalInvoice,
        creditedHalalas: originalInvoice.creditedHalalas - total,
        cancelledHalalas: originalInvoice.cancelledHalalas - total,
      }, originalJournalLines) : null;
      const builtLines = originalInvoice && basis
        ? buildCreditNoteJournalLines({
            ...basis,
            originalTotalHalalas: originalInvoice.totalHalalas,
            originalPaidHalalas: originalInvoice.paidHalalas,
            originalCreditedHalalas: originalInvoice.creditedHalalas - total,
            creditNoteTotalHalalas: total,
            creditNoteVatHalalas: calculateAmounts ? undefined : requestedVat,
          })
        : [
            { ...AC_FALLBACK.revenue, dr: body.subtotalHalalas, cr: 0 },
            ...(requestedVat > 0 ? [{ ...AC_FALLBACK.vatPayable, dr: requestedVat, cr: 0 }] : []),
            { ...AC_FALLBACK.receivable, dr: 0, cr: total },
          ];

      const vat = calculateAmounts
        ? builtLines.filter(line => line.code === GL.vatPayable.code).reduce((sum, line) => sum + line.dr - line.cr, 0)
        : requestedVat;
      const subtotal = calculateAmounts ? total - vat : body.subtotalHalalas;
      if (vat < 0 || subtotal <= 0) throw new BusinessError('تعذر توزيع مبلغ الإشعار بين صافي القيمة والضريبة', 422);

      // Validate the original categories at the rate this route will publish.
      // Never label a mixed base as one standard-rated supply.
      const originalItems = reversalItems(originalInvoice?.items);
      const noteRateBps = adjustmentRate(originalItems, 1500);
      if (originalInvoice && !originalItems) {
        validateAggregateSupply({
          originalTotalHalalas: originalInvoice.totalHalalas,
          originalVatHalalas: originalInvoice.vatHalalas,
          isEInvoice: originalInvoice.isEInvoice,
          vatRateBps: noteRateBps,
        });
        // The client may echo an empty list, but cannot supply a missing tax breakdown.
        if (body.items != null && (!Array.isArray(body.items) || body.items.length > 0)) {
          throw new BusinessError('لا يمكن إثبات بنود الإشعار من فاتورة أصلية بلا تفاصيل', 422);
        }
      }
      if (!originalInvoice) validateStandaloneCredit(body.items, subtotal, vat);
      const noteItems = originalInvoice && basis && originalItems
        ? linkedCreditItems({
            originalTotalHalalas: originalInvoice.totalHalalas,
            originalVatHalalas: originalInvoice.vatHalalas,
            cancelledTotalHalalas: total,
            cancelledOriginalVatHalalas: vat,
            isEInvoice: originalInvoice.isEInvoice,
            vatRateBps: noteRateBps,
            history: basis.history,
          }, originalItems)
        : body.items;

      // ── ZATCA e-invoice record (type 381) ──────────────────────────────────
      // Built from the original invoice's seller snapshot; standalone notes
      // (no original) keep the legacy no-QR behaviour. Client-supplied amounts
      // may not reconcile — never block note creation over the QR.
      let zatcaRecord: ReturnType<typeof buildZatcaInvoiceRecord> | null = null;
      if (originalInvoice?.sellerVatNumber && originalInvoice.sellerNameAr && originalInvoice.isEInvoice) {
        try {
          zatcaRecord = buildZatcaInvoiceRecord({
            uuid:                  crypto.randomUUID(),
            invoiceNumber:         invNum,
            issueDateTime:         now,
            sellerNameAr:          originalInvoice.sellerNameAr,
            sellerNameEn:          originalInvoice.sellerNameEn,
            vatNumber:             originalInvoice.sellerVatNumber,
            crNumber:              originalInvoice.sellerCrNumber,
            buyerName:             body.buyerNameAr ?? originalInvoice.buyerNameAr ?? 'عميل',
            buyerVatNumber:        originalInvoice.buyerVatNumber,
            buyerAddress:          originalInvoice.buyerAddress,
            vatRatePercent:        noteRateBps / 100,
            invoiceTypeCode:       '381',
            subtotalHalalas:       subtotal,
            vatHalalas:            vat,
            totalHalalas:          total,
            items:                 parseStoredInvoiceItems(noteItems),
            originalInvoiceUuid:   originalInvoice.zatcaUuid,
            originalInvoiceNumber: originalInvoice.invoiceNumber,
          });
        } catch (zErr) {
          console.error(JSON.stringify({ event: 'credit_note_zatca_record_failed', invoiceId: invId, error: String(zErr) }));
        }
      }

      // ── Insert credit note invoice ─────────────────────────────────────────
      await tx.insert(invoices).values({
        id:               invId,
        agencyId,
        invoiceNumber:    invNum,
        type:             '381',          // ZATCA type 381 = Credit Note
        originalInvoiceId: body.originalInvoiceId ?? null,
        customerId:       body.customerId         ?? originalInvoice?.customerId ?? null,
        buyerNameAr:      body.buyerNameAr        ?? originalInvoice?.buyerNameAr ?? null,
        buyerNameEn:      originalInvoice?.buyerNameEn ?? null,
        buyerPhone:       originalInvoice?.buyerPhone  ?? null,
        buyerVatNumber:   originalInvoice?.buyerVatNumber ?? null,
        ...(originalInvoice?.buyerAddress ? { buyerAddress: originalInvoice.buyerAddress } : {}),
        sellerNameAr:     originalInvoice?.sellerNameAr ?? null,
        sellerVatNumber:  originalInvoice?.sellerVatNumber ?? null,
        subtotalHalalas:  subtotal,
        vatHalalas:       vat,
        totalHalalas:     total,
        paidHalalas:      0,
        issueDate:        today,
        status:           'issued',
        isEInvoice:       originalInvoice?.isEInvoice ?? false,
        items:            (noteItems ?? null) as never,
        notes:            body.notes ? `${body.reason} — ${body.notes}` : body.reason,
        journalEntryId:   jeId,
        createdBy:        uid,
        zatcaUuid:        zatcaRecord?.uuid ?? crypto.randomUUID(),
        zatcaQr:          zatcaRecord?.qr ?? null,
      });

      const jLines: JL[] = builtLines.map((line, index) => ({
        id: crypto.randomUUID(), entryId: jeId, agencyId,
        accountCode: line.code, accountNameAr: line.ar, accountNameEn: line.en,
        debitHalalas: line.dr, creditHalalas: line.cr, sortOrder: index + 1,
      }));

      const totalDr = jLines.reduce((s, l) => s + l.debitHalalas,  0);
      const totalCr = jLines.reduce((s, l) => s + l.creditHalalas, 0);

      // Defense-in-depth: never post an unbalanced journal entry. For a credit note
      // this catches a client-supplied totalHalalas that ≠ subtotal + vat.
      if (totalDr !== totalCr) {
        throw new BusinessError('القيد المحاسبي للإشعار الدائن غير متوازن — يجب أن يساوي الإجمالي المبلغ الخاضع للضريبة مضافاً إليه الضريبة', 422);
      }

      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNum,
        date:               today,
        descriptionAr:      `إشعار دائن ${invNum} — ${body.reason}`,
        source:             'invoice',
        sourceId:           invId,
        isPosted:           true,
        totalDebitHalalas:  totalDr,
        totalCreditHalalas: totalCr,
        createdBy:          uid,
      });

      await tx.insert(journalLines).values(jLines);

      // Keep the supplier subledger aligned with the exact AP debit posted by the
      // credit note. Allocate the control movement across the original booking's
      // suppliers without per-line rounding drift. A negative supplier balance is
      // valid here: it represents a recoverable amount after an already-paid cost
      // is credited by the supplier.
      const apReversal = jLines
        .filter((line) => line.accountCode === GL.payableSupplier.code)
        .reduce((sum, line) => sum + line.debitHalalas, 0);
      if (apReversal > 0 && originalInvoice?.bookingId) {
        await reverseSupplierCosts(tx, agencyId, originalInvoice.bookingId, originalInvoice.id, apReversal, now, 'note',
          originalInvoice.supplierReversalBaseHalalas);
      }

      return {
        invoiceId: invId, invoiceNumber: invNum,
        ...(calculateAmounts && originalInvoice ? {
          currentInvoice: {
            status: originalInvoice.status, paidHalalas: originalInvoice.paidHalalas,
            creditedHalalas: originalInvoice.creditedHalalas, cancelledHalalas: originalInvoice.cancelledHalalas,
          },
        } : {}),
      };
    });

    if (!replayed) await logAudit({
      agencyId, userId: uid, action: 'create', resource: 'credit_note', resourceId: result.invoiceId,
      after: { invoiceNumber: result.invoiceNumber, reason: body.reason, originalInvoiceId: body.originalInvoiceId },
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'credit_note_create_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
