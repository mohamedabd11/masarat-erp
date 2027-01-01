
import { todayIsoDate } from '@/lib/report-dates';
import { bookingVat, bookingRates } from '@/lib/booking-vat';
import { GL } from '@/lib/gl-accounts';
import { checkCustomerCredit } from '@/lib/customer-credit';
import { NextResponse } from 'next/server';
import { eq, and, sql, asc } from 'drizzle-orm';
import { bookings, bookingLines, agencies, invoices, journalEntries, journalLines, suppliers, groupTripMembers } from '@/lib/schema';
import { groupPriceAmounts } from '@/lib/group-pricing';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { logAudit } from '@/lib/audit';
import { checkRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { acknowledge, deliveryUser } from '@/lib/posting-delivery';
import { postOnce } from '@/lib/post-once';
import { getNextInvoiceNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { buildZatcaInvoiceRecord, submitInvoiceToZatca, inferZatcaExemptionReason } from '@/lib/zatca-einvoice';
import { buildInvoiceJournalLines, buildJournalLinesFromBookingLines } from '@/lib/invoice-journal';
import { buildInvoiceItemsFromLines } from '@/lib/invoice-items';
import type { InvoiceItem } from '@/lib/invoice-items';
import type { ZatcaVatCategory, ZatcaExemptionReason } from '@masarat/zatca';

// Service types whose revenue is deferred until the trip is delivered (IFRS 15).
const DEFERRABLE_SERVICE_TYPES = new Set(['umrah', 'hajj', 'package', 'packages']);

// Pull the travel/service date out of booking.details (no dedicated column on
// the bookings table — dates are stored in the details JSON).
function extractTravelDate(details: Record<string, unknown>): string | null {
  const raw = details['travelDate'] ?? details['serviceDate'] ?? details['departureDate'];
  return typeof raw === 'string' && raw.trim() !== '' ? raw : null;
}

interface InvoiceCreateBody {
  bookingId: string;
  idempotencyKey?: string;
}

// Line items stored in booking.details.lineItems (set at booking-creation time)
interface PackageLineItem {
  descriptionAr:    string;
  descriptionEn?:   string;
  quantity:         number;
  unitPriceHalalas: number;   // VAT-inclusive per unit
  totalHalalas:     number;   // VAT-inclusive total (= quantity × unitPriceHalalas)
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const ack = await acknowledge(request, agencyId, uid, 'createInvoice');
    if (ack) return ack;

    const rl = await checkRateLimit(`${agencyId}:${getClientIp(request)}`, 'financial');
    if (!rl.success) {
      return NextResponse.json(
        { error: 'تجاوزت الحد المسموح به من الطلبات. حاول مرة أخرى بعد دقيقة.' },
        { status: 429, headers: rateLimitHeaders(rl) },
      );
    }

    const body = await request.json() as InvoiceCreateBody;
    const { bookingId } = body;

    if (!bookingId) {
      return NextResponse.json({ error: 'bookingId مطلوب' }, { status: 400 });
    }

    // Preserve keyless clients. Only a caller-supplied key can link separate requests.
    const intent = { ...body, idempotencyKey: body.idempotencyKey ?? crypto.randomUUID() };
    const { result, replayed, delivery } = await postOnce(agencyId, 'createInvoice', intent, async tx => {

      // ── 1. Read ────────────────────────────────────────────────────────
      const [booking] = await tx.select().from(bookings).where(
        and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)),
      ).for('update');
      if (!booking) throw new BusinessError(`الحجز ${bookingId} غير موجود`, 404);

      const [agency] = await tx.select().from(agencies).where(eq(agencies.id, agencyId));
      if (!agency) throw new BusinessError(`الوكالة ${agencyId} غير موجودة`, 404);

      // ── 1b. Query booking lines (new source of truth for amounts) ─────
      // Active non-legacy lines drive VAT, items, and journal entries.
      // Bookings without any non-legacy lines fall back to the aggregated
      // amounts stored on the booking itself (backward-compatible path).
      const allBookingLines = await tx.select().from(bookingLines)
        .where(and(eq(bookingLines.bookingId, bookingId), eq(bookingLines.agencyId, agencyId)))
        .orderBy(asc(bookingLines.sortOrder), asc(bookingLines.createdAt));
      const activeLines = allBookingLines.filter(l => !l.isLegacy && l.status === 'active');
      const hasActiveLines = activeLines.length > 0;

      // ── 2. Validate ────────────────────────────────────────────────────
      if (booking.status !== 'confirmed' && booking.status !== 'completed') {
        throw new BusinessError(`لا يمكن إصدار فاتورة للحجز بحالة: ${booking.status}`, 400);
      }

      // Check no existing invoice for this booking
      const [existingInvoice] = await tx.select({ id: invoices.id }).from(invoices).where(
        and(eq(invoices.bookingId, bookingId), eq(invoices.agencyId, agencyId)),
      ).limit(1);
      if (existingInvoice) throw new BusinessError(`الحجز ${bookingId} لديه فاتورة بالفعل`, 409);

      if (hasActiveLines && allBookingLines.some(l => l.isLegacy && l.status === 'active')) {
        throw new BusinessError('يجمع الحجز بين مبالغ تاريخية وبنود حديثة. يلزم مراجعتها قبل إصدار الفاتورة', 422);
      }
      if (!hasActiveLines && allBookingLines.some(l => !l.isLegacy)) {
        throw new BusinessError('لا توجد بنود نشطة لإصدار الفاتورة', 422);
      }

      // ── 3. Period lock check ────────────────────────────────────────────
      const now = new Date();
      await assertPeriodOpen(agencyId, todayIsoDate(now), tx);

      // ── 3b. Calculate amounts ────────────────────────────────────────────
      const year = Number(todayIsoDate(now).slice(0, 4));
      const isVatRegistered = agency.isVatRegistered === true;
      const vatRateDecimal  = (agency.vatRate ?? 15) / 100;

      const details      = (booking.details ?? {}) as Record<string, unknown>;
      const revenueModel = (details['revenueModel'] as string | undefined) ?? 'principal';
      const vatScheme    = (details['vatScheme']    as string | undefined) ?? 'standard';

      let subtotalExclVat: number;
      let totalVat: number;
      let finalGrandTotal: number;

      if (hasActiveLines) {
        // A group member's explicit price basis is an immutable server snapshot.
        // Keep ordinary net-priced lines on their existing strict VAT rule.
        let groupAmounts: ReturnType<typeof groupPriceAmounts> | null = null;
        if (details['source'] === 'group_member') {
          const [member] = await tx.select().from(groupTripMembers).where(and(eq(groupTripMembers.bookingId, bookingId), eq(groupTripMembers.agencyId, agencyId)));
          if (!member || member.enteredPriceHalalas == null || member.priceIncludesVatSnapshot == null || activeLines.length !== 1 || activeLines[0]!.revenueModel !== 'principal' || activeLines[0]!.quantity !== 1) {
            throw new BusinessError('بيانات سعر عضو المجموعة تحتاج مراجعة قبل الفوترة', 422);
          }
          groupAmounts = groupPriceAmounts(member.enteredPriceHalalas, member.priceIncludesVatSnapshot, isVatRegistered, agency.vatRate ?? 15);
        }
        for (const line of activeLines) {
          const rate = isVatRegistered && line.vatCategory === 'S' ? (agency.vatRate ?? 15) * 100 : 0;
          const price = line.totalPriceExclVatHalalas;
          const cost = line.totalCostHalalas;
          if (!['S', 'Z', 'E', 'O'].includes(line.vatCategory) || !bookingRates.has(rate)
              || ![price, cost].every(n => Number.isSafeInteger(n) && n >= 0)
              || (isVatRegistered && line.vatRateBps !== rate)
              || (groupAmounts && (price !== groupAmounts.net || line.vatCategory !== groupAmounts.vatCategory || line.vatRateBps !== groupAmounts.rateBps || booking.totalPriceHalalas !== groupAmounts.total))
              || line.vatHalalas !== (groupAmounts?.vat ?? bookingVat(price, cost, line.revenueModel, rate))) {
            throw new BusinessError('بيانات ضريبة البند لا تطابق الفئة أو معدل المنشأة أو أساس الضريبة. يلزم مراجعة الحجز', 422);
          }
        }
        // ── NEW PATH: amounts sourced from booking_lines ─────────────────
        // Each line carries its own vatCategory and vatRateBps, enabling
        // correct mixed-supply VAT (e.g. 0% flight + 15% hotel).
        subtotalExclVat = activeLines.reduce((s, l) => s + l.totalPriceExclVatHalalas, 0);
        totalVat        = isVatRegistered
          ? activeLines.reduce((s, l) => s + l.vatHalalas, 0)
          : 0;
        finalGrandTotal = subtotalExclVat + totalVat;
      } else {
        // ── LEGACY PATH: amounts sourced from booking aggregated totals ──
        const grandTotal = booking.totalPriceHalalas;
        const storedCost = booking.costPriceHalalas;

        if (!isVatRegistered) {
          subtotalExclVat = grandTotal;
          totalVat        = 0;
          finalGrandTotal = grandTotal;
        } else if (revenueModel === 'agent') {
          const storedFee = (details['serviceFee'] as number | undefined) ?? 0;
          const storedVat = (details['vatAmount']  as number | undefined) ?? 0;
          subtotalExclVat = storedCost + storedFee;
          totalVat        = storedVat;
          finalGrandTotal = grandTotal;
        } else if (vatScheme === 'margin' && storedCost > 0) {
          // ZATCA Margin Scheme: VAT base = profit margin only
          const margin    = Math.max(0, grandTotal - storedCost);
          totalVat        = Math.round(margin * vatRateDecimal / (1 + vatRateDecimal));
          subtotalExclVat = margin - totalVat;
          finalGrandTotal = grandTotal;
        } else {
          subtotalExclVat = Math.round(grandTotal / (1 + vatRateDecimal));
          totalVat        = grandTotal - subtotalExclVat;
          finalGrandTotal = grandTotal;
        }
      }

      // ── 4. Zero-amount guard ────────────────────────────────────────────
      if (
        !Number.isSafeInteger(subtotalExclVat) ||
        !Number.isSafeInteger(totalVat) ||
        !Number.isSafeInteger(finalGrandTotal) ||
        subtotalExclVat < 0 || totalVat < 0 || finalGrandTotal <= 0
      ) {
        throw new BusinessError('لا يمكن إصدار فاتورة بمبلغ صفر أو غير صالح — يرجى تحديث سعر الحجز أولاً', 400);
      }
      if (Math.abs(subtotalExclVat + totalVat - finalGrandTotal) > 100) {
        throw new BusinessError('خطأ في تقريب المبالغ — الفرق يتجاوز الحد المسموح (1 ر.س)', 400);
      }

      // ── 4b. Credit-limit guard + buyer VAT number snapshot ──────────────
      const customer = booking.customerId
        ? await checkCustomerCredit(tx, agencyId, booking.customerId, finalGrandTotal) : null;
      const buyerVatNumber = customer?.vatNumber ?? null;

      // ── 5. Counter + IDs ────────────────────────────────────────────────
      const invoiceNumber = await getNextInvoiceNumber(agencyId, 'taxInvoice', year, tx);
      const jeNumber      = await getNextJournalNumber(agencyId, year, tx);
      const invoiceId     = crypto.randomUUID();
      const jeId          = crypto.randomUUID();

      const today  = todayIsoDate(now);
      const period = today.slice(0, 7);

      // ── 5b. IFRS 15 deferred-revenue check ──────────────────────────────
      // For future-dated Umrah/Hajj/package bookings the performance obligation
      // is satisfied on the travel date, so revenue is deferred (credited to
      // 3201 Deferred Revenue instead of 4100 Travel Services) until then.
      const travelDate    = extractTravelDate(details);
      const isDeferrable   = details['source'] === 'group_member' || DEFERRABLE_SERVICE_TYPES.has(booking.serviceType ?? '');
      const isFutureTravel = travelDate != null && travelDate > today;
      const deferRevenue   = isDeferrable && isFutureTravel;

      // ── 6. Build journal lines & invoice items ──────────────────────────
      const typeLabel = BOOKING_TYPE_LABELS[booking.serviceType ?? ''] ?? { ar: 'خدمة سفر', en: 'Travel Service' };

      let jLines: Array<{ code: string; ar: string; en: string; dr: number; cr: number }>;
      let invoiceItems: InvoiceItem[];

      // International transport (VATEX-SA-32) is signalled per-booking via
      // booking.details.isInternational — set at booking creation for flights.
      const isInternational = details['isInternational'] === true;

      if (hasActiveLines) {
        // New path: per-line VAT, per-line revenue model
        jLines       = buildJournalLinesFromBookingLines(activeLines, isVatRegistered, deferRevenue);
        invoiceItems = buildInvoiceItemsFromLines(activeLines, isVatRegistered, booking.serviceType, isInternational);
      } else {
        // Legacy path: aggregated amounts
        const storedCost = booking.costPriceHalalas;
        jLines = buildInvoiceJournalLines(
          revenueModel, isVatRegistered, finalGrandTotal, storedCost,
          (details['serviceFee'] as number | undefined) ?? 0, totalVat, subtotalExclVat,
          deferRevenue,
        );
        // Legacy bookings have one VAT treatment for the whole booking — a
        // VAT-registered agency issuing a zero-VAT invoice means the booking
        // itself is zero-rated (Z), not standard-rated (S).
        const legacyVatCategory: ZatcaVatCategory | undefined = !isVatRegistered ? undefined : (totalVat > 0 ? 'S' : 'Z');
        const legacyExemptionReason = legacyVatCategory
          ? inferZatcaExemptionReason(legacyVatCategory, null, booking.serviceType, isInternational)
          : undefined;
        invoiceItems = buildInvoiceItems(
          details['lineItems'], finalGrandTotal, subtotalExclVat, totalVat, typeLabel,
          legacyVatCategory, legacyExemptionReason,
        );
      }

      // ── ZATCA e-invoice record — only for VAT-registered agencies ────────
      // Builds the UUID + Phase 1 QR + validated UBL payload in one place;
      // throws if the amounts cannot form a ZATCA-valid document.
      const zatcaRecord = isVatRegistered && agency.vatNumber
        ? buildZatcaInvoiceRecord({
            uuid:            crypto.randomUUID(),
            invoiceNumber,
            issueDateTime:   now,
            sellerNameAr:    agency.nameAr,
            sellerNameEn:    agency.nameEn,
            vatNumber:       agency.vatNumber,
            crNumber:        agency.crNumber,
            buyerName:       booking.customerNameAr || booking.customerNameEn || 'عميل نقدي',
            buyerVatNumber,
            vatRatePercent:  agency.vatRate ?? 15,
            subtotalHalalas: subtotalExclVat,
            vatHalalas:      totalVat,
            totalHalalas:    finalGrandTotal,
            items:           invoiceItems,
          })
        : null;

      // ── 6. Write ────────────────────────────────────────────────────────
      await tx.insert(invoices).values({
        id:              invoiceId,
        agencyId,
        invoiceNumber,
        type:            '388',
        bookingId,
        customerId:      booking.customerId ?? null,
        sellerNameAr:    agency.nameAr,
        sellerNameEn:    agency.nameEn ?? agency.nameAr,
        sellerVatNumber: agency.vatNumber ?? null,
        sellerCrNumber:  agency.crNumber  ?? null,
        buyerNameAr:     booking.customerNameAr ?? '',
        buyerNameEn:     booking.customerNameEn ?? '',
        buyerPhone:      booking.customerPhone  ?? '',
        buyerVatNumber,
        subtotalHalalas: subtotalExclVat,
        vatHalalas:      totalVat,
        totalHalalas:    finalGrandTotal,
        paidHalalas:     0,
        issueDate:       today,
        status:          'issued',
        // Agent fees may already be recognized in full at issuance.
        deferredUntil:   deferRevenue && jLines.some(l => l.code === GL.deferredRevenue.code && l.cr > 0)
          ? travelDate : null,
        isEInvoice:      isVatRegistered,
        items:           invoiceItems,
        journalEntryId:  jLines.length > 0 ? jeId : null,
        createdBy:       uid,
        zatcaUuid:       zatcaRecord?.uuid ?? crypto.randomUUID(),
        zatcaQr:         zatcaRecord?.qr ?? null,
      });

      if (jLines.length > 0) {
        await tx.insert(journalEntries).values({
          id:                  jeId,
          agencyId,
          entryNumber:         jeNumber,
          date:                today,
          descriptionAr:       `فاتورة رقم ${invoiceNumber} - ${typeLabel.ar}`,
          descriptionEn:       `Invoice ${invoiceNumber} - ${typeLabel.en}`,
          source:              'invoice',
          sourceId:            invoiceId,
          serviceType:         booking.serviceType ?? null,
          isPosted:            true,
          totalDebitHalalas:   jLines.reduce((s, l) => s + l.dr, 0),
          totalCreditHalalas:  jLines.reduce((s, l) => s + l.cr, 0),
          createdBy:           uid,
        });

        for (let i = 0; i < jLines.length; i++) {
          const l = jLines[i]!;
          await tx.insert(journalLines).values({
            id:            crypto.randomUUID(),
            entryId:       jeId,
            agencyId,
            accountCode:   l.code,
            accountNameAr: l.ar,
            accountNameEn: l.en,
            debitHalalas:  l.dr,
            creditHalalas: l.cr,
            sortOrder:     i + 1,
          });
        }
      }

      // Maintain the supplier (AP) subledger at invoice time. The journal
      // credits account 2000 per costed line, but suppliers.balanceHalalas was
      // only ever decremented on payment — never incremented here — so AP aging
      // understated liabilities vs GL 2000 (CRIT-9). Attribute the AP credit to
      // each line's supplier and increment. Lines with no supplierId (in-house /
      // legacy) stay unattributed and are surfaced by the supplier-aging recon.
      if (hasActiveLines) {
        const apBySupplier = new Map<string, number>();
        for (const l of activeLines) {
          if (l.supplierId && l.totalCostHalalas > 0) {
            apBySupplier.set(l.supplierId, (apBySupplier.get(l.supplierId) ?? 0) + l.totalCostHalalas);
          }
        }
        for (const [sid, amt] of apBySupplier) {
          await tx.update(suppliers)
            .set({ balanceHalalas: sql`${suppliers.balanceHalalas} + ${amt}`, updatedAt: now })
            .where(and(eq(suppliers.id, sid), eq(suppliers.agencyId, agencyId)));
        }
      }

      // Issuing an invoice does not complete delivery of the service.
      await tx.update(bookings)
        .set({ updatedAt: now })
        .where(and(eq(bookings.id, bookingId), eq(bookings.agencyId, agencyId)));

      return { invoiceId, invoiceNumber };
    }, deliveryUser(request, uid));

    if (!replayed) await logAudit({
      agencyId, userId: uid, action: 'create', resource: 'invoice',
      resourceId: result.invoiceId,
      after: { invoiceNumber: result.invoiceNumber, bookingId },
    });

    // Phase 2 clearance/reporting — internally gated on production onboarding
    // (skips with no network cost otherwise) and never throws; a failed
    // submission is recorded on the invoice (zatca_status='failed') for retry.
    const zatca = replayed ? { status: 'skipped' } : await submitInvoiceToZatca(agencyId, result.invoiceId);

    return NextResponse.json({ success: true, ...delivery, ...result, zatcaStatus: zatca.status });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    // PostgreSQL unique_violation (23505) — duplicate invoice for same booking
    if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === '23505') {
      return NextResponse.json({ error: 'الحجز لديه فاتورة بالفعل' }, { status: 409 });
    }
    console.error(JSON.stringify({ event: 'create_invoice_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// ─── helpers ──────────────────────────────────────────────────────────────────

const BOOKING_TYPE_LABELS: Record<string, { ar: string; en: string }> = {
  flight:    { ar: 'حجز طيران',    en: 'Flight Booking' },
  hotel:     { ar: 'حجز فندق',     en: 'Hotel Booking' },
  package:   { ar: 'باقة سياحية',  en: 'Tour Package' },
  flight_hotel: { ar: 'طيران + فندق', en: 'Flight + Hotel' },
  group_trip:   { ar: 'رحلة مجموعة', en: 'Group Trip' },
  umrah:     { ar: 'برنامج عمرة',  en: 'Umrah Program' },
  hajj:      { ar: 'برنامج حج',    en: 'Hajj Program' },
  visa:      { ar: 'خدمة تأشيرة',  en: 'Visa Service' },
  insurance: { ar: 'تأمين سفر',    en: 'Travel Insurance' },
  transport: { ar: 'خدمة نقل',     en: 'Transport Service' },
};

// ─── buildInvoiceItems ────────────────────────────────────────────────────────
// Returns a multi-line items array when booking.details.lineItems is valid,
// falling back to a single summary line otherwise.
//
// VAT is distributed proportionally across lines (last line absorbs rounding
// remainder) so sum(item.vatHalalas) always equals the invoice totalVat.
function buildInvoiceItems(
  rawLineItems: unknown,
  grandTotal:      number,
  subtotalExclVat: number,
  totalVat:        number,
  typeLabel:       { ar: string; en: string },
  vatCategory?:     ZatcaVatCategory,
  exemptionReason?: ZatcaExemptionReason,
): InvoiceItem[] {
  // ── Validate rawLineItems ────────────────────────────────────────────────
  if (!Array.isArray(rawLineItems) || rawLineItems.length === 0) {
    return [{ description: typeLabel.ar, descriptionEn: typeLabel.en, quantity: 1, unitPriceHalalas: subtotalExclVat, vatHalalas: totalVat, totalHalalas: grandTotal, vatCategory, exemptionReason }];
  }

  const lineItems = rawLineItems as PackageLineItem[];
  for (const item of lineItems) {
    if (!item.descriptionAr || typeof item.descriptionAr !== 'string') {
      return [{ description: typeLabel.ar, descriptionEn: typeLabel.en, quantity: 1, unitPriceHalalas: subtotalExclVat, vatHalalas: totalVat, totalHalalas: grandTotal, vatCategory, exemptionReason }];
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      return [{ description: typeLabel.ar, descriptionEn: typeLabel.en, quantity: 1, unitPriceHalalas: subtotalExclVat, vatHalalas: totalVat, totalHalalas: grandTotal, vatCategory, exemptionReason }];
    }
    if (!Number.isInteger(item.totalHalalas) || item.totalHalalas <= 0) {
      return [{ description: typeLabel.ar, descriptionEn: typeLabel.en, quantity: 1, unitPriceHalalas: subtotalExclVat, vatHalalas: totalVat, totalHalalas: grandTotal, vatCategory, exemptionReason }];
    }
  }

  // Validate sum of line item totals equals invoice grand total
  const lineSum = lineItems.reduce((s, l) => s + l.totalHalalas, 0);
  if (lineSum !== grandTotal) {
    // Sum mismatch — fall back to single line rather than produce invalid ZATCA document
    return [{ description: typeLabel.ar, descriptionEn: typeLabel.en, quantity: 1, unitPriceHalalas: subtotalExclVat, vatHalalas: totalVat, totalHalalas: grandTotal, vatCategory, exemptionReason }];
  }

  // ── Distribute VAT proportionally ────────────────────────────────────────
  let vatAssigned = 0;
  return lineItems.map((item, idx) => {
    const isLast   = idx === lineItems.length - 1;
    const itemVat  = isLast
      ? totalVat - vatAssigned
      : Math.round(totalVat * (item.totalHalalas / grandTotal));
    if (!isLast) vatAssigned += itemVat;
    const itemSubtotal     = item.totalHalalas - itemVat;
    const unitPriceExclVat = item.quantity > 0 ? Math.round(itemSubtotal / item.quantity) : itemSubtotal;
    return {
      description:      item.descriptionAr,
      descriptionEn:    item.descriptionEn ?? null,
      quantity:         item.quantity,
      unitPriceHalalas: unitPriceExclVat,
      vatHalalas:       itemVat,
      totalHalalas:     item.totalHalalas,
      vatCategory,
      exemptionReason,
    };
  });
}

// Journal builders now live in `lib/invoice-journal.ts` (extracted for unit
// testing + a guaranteed Σdr === Σcr balance). See buildJournalLinesFromBookingLines
// and buildInvoiceJournalLines imported at the top of this file.
