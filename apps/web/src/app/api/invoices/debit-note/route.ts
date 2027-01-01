
import { todayIsoDate } from '@/lib/report-dates';
import { readInvoiceNoteRequest } from '@/lib/invoice-note-request';
import { checkNoteAmounts, debitTreatment } from '@/lib/note-validation';
import { checkCustomerCredit } from '@/lib/customer-credit';
import { NextResponse } from 'next/server';
import { eq, and, ne, sql } from 'drizzle-orm';
import { invoices, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { logAudit } from '@/lib/audit';
import { lockNoteOriginal, postInvoiceNote } from '@/lib/invoice-note';
import { getNextInvoiceNumber, getNextJournalNumber, type InvoiceType } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { GL } from '@/lib/gl-accounts';
import { buildZatcaInvoiceRecord } from '@/lib/zatca-einvoice';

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
      lines:              Array<{ descriptionAr: string; descriptionEn?: string; quantity: number; unitPriceHalalas: number }>;
      reason:             string;
      notes?:             string;
      idempotencyKey?:    string;
    };

    if (typeof body?.reason !== 'string' || !body.reason.trim()) {
      return NextResponse.json({ error: 'سبب الإشعار المدين مطلوب' }, { status: 400 });
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      return NextResponse.json({ error: 'يجب إضافة بند واحد على الأقل' }, { status: 400 });
    }
    for (const line of body.lines) {
      if (typeof line?.descriptionAr !== 'string' || !line.descriptionAr.trim()) {
        return NextResponse.json({ error: 'وصف البند مطلوب لكل سطر' }, { status: 400 });
      }
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
        return NextResponse.json({ error: 'الكمية يجب أن تكون عدداً صحيحاً موجباً' }, { status: 400 });
      }
      if (!Number.isSafeInteger(line.unitPriceHalalas) || line.unitPriceHalalas < 0) {
        return NextResponse.json({ error: 'سعر البند غير صالح' }, { status: 400 });
      }
    }

    const { result, replayed } = await postInvoiceNote(agencyId, 'debitNote', body, async (tx) => {
      const now   = new Date();
      const year  = Number(todayIsoDate(now).slice(0, 4));
      const today = todayIsoDate(now);
      await assertPeriodOpen(agencyId, today, tx);

      const originalInvoice = await lockNoteOriginal(tx, agencyId, body);
      const subtotal = body.lines.reduce((sum, l) => sum + l.quantity * l.unitPriceHalalas, 0);
      if (!Number.isSafeInteger(subtotal)) throw new BusinessError('إجمالي البنود غير صالح', 400);
      if (subtotal <= 0) throw new BusinessError('إجمالي الإشعار المدين يجب أن يكون أكبر من صفر', 422);

      const base = originalInvoice?.subtotalHalalas ?? 0;
      const tax = originalInvoice?.vatHalalas ?? 0;
      // Even without a line snapshot, the original must supply a usable base
      // and reconcile exactly. Do not turn a missing base into zero VAT.
      if (originalInvoice && (![base, tax, originalInvoice.totalHalalas].every(Number.isSafeInteger)
          || base <= 0 || tax < 0 || base + tax !== originalInvoice.totalHalalas)) {
        throw new BusinessError('مبالغ الفاتورة الأصلية غير مكتملة أو غير متطابقة. يلزم مراجعتها قبل إصدار الإشعار', 422);
      }
      const treatment = originalInvoice ? debitTreatment(originalInvoice.items, base, tax) : undefined;
      const numerator = treatment?.vatRateBps ?? tax;
      const denominator = treatment?.vatRateBps ? 10000 : base;
      const vatRate = denominator > 0 ? numerator / denominator : 0;
      // Round cumulative VAT once per boundary. Differences are nonnegative
      // and sum exactly to the document VAT even for very small line amounts.
      const vatOn = (net: number) => denominator > 0
        ? Number((BigInt(net) * BigInt(numerator) + BigInt(denominator) / 2n) / BigInt(denominator))
        : 0;
      const vat = vatOn(subtotal);
      const total = subtotal + vat;
      checkNoteAmounts(body, subtotal, vat);
      if (vat < 0 || !Number.isSafeInteger(total)) throw new BusinessError('إجمالي الإشعار غير صالح', 400);

      if (originalInvoice) {
        // Read after acquiring the original row lock, in a separate statement
        // so READ COMMITTED sees any debit committed while we waited.
        const [prior] = await tx.select({ amount: sql<string>`coalesce(sum(${invoices.totalHalalas}), 0)` })
          .from(invoices).where(and(
            eq(invoices.agencyId, agencyId), eq(invoices.originalInvoiceId, originalInvoice.id),
            eq(invoices.type, '383'), ne(invoices.status, 'cancelled'),
          ));
        if (Number(prior!.amount) + total > originalInvoice.totalHalalas) {
          throw new BusinessError('إجمالي الإشعارات المدينة يتجاوز قيمة الفاتورة الأصلية', 422);
        }
      }

      const customerId = originalInvoice?.customerId ?? body.customerId;
      if (customerId) await checkCustomerCredit(tx, agencyId, customerId, total);

      const invNum = await getNextInvoiceNumber(agencyId, 'debitNote' as InvoiceType, year, tx);
      const jeNum  = await getNextJournalNumber(agencyId, year, tx);
      const invId  = crypto.randomUUID();
      const jeId   = crypto.randomUUID();

      let netSoFar = 0;
      let vatSoFar = 0;
      const items = body.lines.map(l => {
        const net = l.quantity * l.unitPriceHalalas;
        netSoFar += net;
        const cumulativeVat = vatOn(netSoFar);
        const itemVat = cumulativeVat - vatSoFar;
        vatSoFar = cumulativeVat;
        checkNoteAmounts(l, net, itemVat);
        return {
          ...treatment,
          description:      l.descriptionAr,
          descriptionEn:    l.descriptionEn ?? null,
          quantity:         l.quantity,
          unitPriceHalalas: l.unitPriceHalalas,
          vatHalalas:       itemVat,
          totalHalalas:     net + itemVat,
        };
      });

      // ── Resolve GL accounts from original invoice's journal ─────────────────
      type AccLine = { code: string; ar: string; en: string };
      let revenueAc: AccLine = AC_FALLBACK.revenue;

      if (originalInvoice?.journalEntryId) {
        const origLines = await tx.select().from(journalLines)
          .where(and(eq(journalLines.entryId, originalInvoice.journalEntryId), eq(journalLines.agencyId, agencyId)));
        // Revenue line: the Cr line that is NOT AR, NOT VAT
        const revLine = origLines.find(l =>
          l.creditHalalas > 0 &&
          l.accountCode !== '1120' &&
          l.accountCode !== '2200' &&
          l.accountCode !== '5000' &&
          l.accountCode !== '2000',
        );
        if (revLine) {
          revenueAc = { code: revLine.accountCode, ar: revLine.accountNameAr ?? '', en: revLine.accountNameEn ?? revLine.accountNameAr ?? '' };
        }
      }

      // ── ZATCA e-invoice record (type 383) ────────────────────────────────────
      // Items reconcile by construction, but
      // never block note creation over the QR.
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
            vatRatePercent:        Math.round(vatRate * 100),
            invoiceTypeCode:       '383',
            subtotalHalalas:       subtotal,
            vatHalalas:            vat,
            totalHalalas:          total,
            items,
            originalInvoiceUuid:   originalInvoice.zatcaUuid,
            originalInvoiceNumber: originalInvoice.invoiceNumber,
          });
        } catch (zErr) {
          console.error(JSON.stringify({ event: 'debit_note_zatca_record_failed', invoiceId: invId, error: String(zErr) }));
        }
      }

      // ── Insert debit note invoice ────────────────────────────────────────────
      await tx.insert(invoices).values({
        id:                invId,
        agencyId,
        invoiceNumber:     invNum,
        type:              '383',          // ZATCA type 383 = Debit Note
        originalInvoiceId: body.originalInvoiceId ?? null,
        customerId:        body.customerId         ?? originalInvoice?.customerId ?? null,
        buyerNameAr:       body.buyerNameAr        ?? originalInvoice?.buyerNameAr ?? null,
        buyerNameEn:       originalInvoice?.buyerNameEn ?? null,
        buyerPhone:        originalInvoice?.buyerPhone  ?? null,
        buyerVatNumber:    originalInvoice?.buyerVatNumber ?? null,
        sellerNameAr:      originalInvoice?.sellerNameAr ?? null,
        sellerVatNumber:   originalInvoice?.sellerVatNumber ?? null,
        subtotalHalalas:   subtotal,
        vatHalalas:        vat,
        totalHalalas:      total,
        paidHalalas:       0,
        issueDate:         today,
        status:            'issued',
        isEInvoice:        originalInvoice?.isEInvoice ?? false,
        items:             items as never,
        notes:             body.notes ? `${body.reason} — ${body.notes}` : body.reason,
        journalEntryId:    jeId,
        createdBy:         uid,
        zatcaUuid:         zatcaRecord?.uuid ?? crypto.randomUUID(),
        zatcaQr:           zatcaRecord?.qr ?? null,
      });

      // ── GL: debit note INCREASES amount owed ────────────────────────────────
      // Dr AR (1120) / Cr Revenue (4100) [+ Cr VAT Payable (2200) if VAT applies]
      type JL = { id: string; entryId: string; agencyId: string; accountCode: string; accountNameAr: string; accountNameEn: string; debitHalalas: number; creditHalalas: number; sortOrder: number };

      const jLines: JL[] = [
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: AC_FALLBACK.receivable.code, accountNameAr: AC_FALLBACK.receivable.ar, accountNameEn: AC_FALLBACK.receivable.en, debitHalalas: total,    creditHalalas: 0,       sortOrder: 1 },
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: revenueAc.code,              accountNameAr: revenueAc.ar,              accountNameEn: revenueAc.en,              debitHalalas: 0,        creditHalalas: subtotal, sortOrder: 2 },
        ...(vat > 0 ? [{ id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: AC_FALLBACK.vatPayable.code, accountNameAr: AC_FALLBACK.vatPayable.ar, accountNameEn: AC_FALLBACK.vatPayable.en, debitHalalas: 0, creditHalalas: vat, sortOrder: 3 } as JL] : []),
      ];

      const totalDr = jLines.reduce((s, l) => s + l.debitHalalas,  0);
      const totalCr = jLines.reduce((s, l) => s + l.creditHalalas, 0);

      // Defense-in-depth: never post an unbalanced journal entry.
      if (totalDr !== totalCr) {
        throw new BusinessError('القيد المحاسبي للإشعار المدين غير متوازن', 422);
      }

      await tx.insert(journalEntries).values({
        id:                 jeId,
        agencyId,
        entryNumber:        jeNum,
        date:               today,
        descriptionAr:      `إشعار مدين رقم ${invNum} — ${body.reason}`,
        source:             'invoice',
        sourceId:           invId,
        isPosted:           true,
        totalDebitHalalas:  totalDr,
        totalCreditHalalas: totalCr,
        createdBy:          uid,
      });

      await tx.insert(journalLines).values(jLines);

      return { invoiceId: invId, invoiceNumber: invNum };
    });

    if (!replayed) await logAudit({
      agencyId, userId: uid, action: 'create', resource: 'debit_note', resourceId: result.invoiceId,
      after: { invoiceNumber: result.invoiceNumber, reason: body.reason, originalInvoiceId: body.originalInvoiceId },
    });
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'debit_note_create_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
