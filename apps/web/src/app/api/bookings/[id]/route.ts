import { invalidBookingDates } from '@/lib/booking-dates';
import { NextResponse } from 'next/server';
import { eq, and, ne, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bookings, invoices, bookingLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_AGENT_UP, authCanAccessFeature } from '@/lib/api-auth';
import { userHasFeature } from '@/lib/user-permissions';
import { logAudit } from '@/lib/audit';
import { bookingVisibility, presentBookingData } from '@/lib/booking-visibility';

const VALID_STATUSES = new Set(['draft', 'confirmed', 'completed', 'cancelled']);

// Fields that cannot be changed after an invoice is issued
const LOCKED_AFTER_INVOICE = new Set([
  'serviceType', 'customerId', 'details',
]);

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const auth = await verifyAuth(request);
    const { agencyId, role, permissions } = auth;
    const canViewInvoices = authCanAccessFeature(auth, 'invoices');
    const [booking] = await db.select().from(bookings)
      .where(and(eq(bookings.id, params.id), eq(bookings.agencyId, agencyId)));
    if (!booking) return NextResponse.json({ error: 'الحجز غير موجود' }, { status: 404 });

    // Fetch the booking's live (non-cancelled) invoice ID so the detail page
    // can show payment / refund actions without a separate request.
    const [liveInvoice] = await db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        status: invoices.status,
        totalHalalas: invoices.totalHalalas,
        paidHalalas: invoices.paidHalalas,
        creditedHalalas: invoices.creditedHalalas,
      })
      .from(invoices)
      .where(and(
        eq(invoices.bookingId, params.id),
        eq(invoices.agencyId, agencyId),
        ne(invoices.status, 'cancelled'),
        sql`${invoices.type} IN ('380','388')`,
      ))
      .limit(1);

    // Reconstruct pricing object from stored details + numeric columns
    const det = (booking.details ?? {}) as Record<string, unknown>;
    const costSuppliers = await db.selectDistinct({ id: bookingLines.supplierId, name: bookingLines.supplierName })
      .from(bookingLines).where(and(eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, booking.id),
        eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false), sql`${bookingLines.totalCostHalalas} > 0`));
    const supplierId = costSuppliers[0]?.id ?? null;
    const singleSupplier = supplierId && costSuppliers.every(supplier => supplier.id === supplierId)
      ? costSuppliers[0] : null;
    const enriched = {
      ...booking,
      customerName: {
        ar: booking.customerNameAr ?? '',
        en: booking.customerNameEn ?? booking.customerNameAr ?? '',
      },
      supplierId: singleSupplier?.id ?? null,
      supplierName: singleSupplier?.name ?? (String(det['supplierName'] ?? '') || null),
      supplierRef:  String(det['supplierRef']  ?? '') || null,
      hasInvoice: !!liveInvoice,
      paidHalalas: canViewInvoices ? booking.paidHalalas : undefined,
      ...(canViewInvoices && {
        invoiceIds: liveInvoice ? [liveInvoice.id] : [],
        invoiceNumber: liveInvoice?.invoiceNumber ?? null,
        invoiceStatus: liveInvoice?.status ?? null,
        invoiceTotalHalalas: liveInvoice?.totalHalalas ?? null,
        invoicePaidHalalas: liveInvoice?.paidHalalas ?? null,
        invoiceCreditedHalalas: liveInvoice?.creditedHalalas ?? null,
      }),
      pricing: {
        revenueModel: String(det['revenueModel'] ?? 'principal'),
        currency:     String(det['currency']     ?? 'SAR'),
        totalCost:    booking.costPriceHalalas,
        serviceFee:   Number(det['serviceFee']   ?? 0),
        vatAmount:    Number(det['vatAmount']     ?? 0),
        totalAmount:  booking.totalPriceHalalas,
        commission:   Number(det['serviceFee']   ?? 0),
      },
    };
    return NextResponse.json({ booking: presentBookingData(enriched, bookingVisibility(role, permissions)) });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_AGENT_UP]);
    const body = await request.json() as Record<string, unknown>;
    const now  = new Date();
    const reason = body['cancellationReason'];
    if (body['status'] === 'cancelled' && reason !== undefined &&
        (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500)) {
      return NextResponse.json({ error: 'سبب الإلغاء غير صالح' }, { status: 400 });
    }

    if (body['details'] && typeof body['details'] === 'object') {
      const issue = invalidBookingDates(body['details'] as Record<string, unknown>);
      if (issue) return NextResponse.json({ error: issue }, { status: 400 });
    }

    // Validate status value if provided
    if (body['status'] !== undefined && !VALID_STATUSES.has(body['status'] as string)) {
      return NextResponse.json(
        { error: `حالة غير صالحة: ${body['status']}. القيم المقبولة: draft، confirmed، completed، cancelled` },
        { status: 400 },
      );
    }

    const result = await db.transaction(async (tx) => {
      // Check if booking exists and belongs to this agency
      const [existing] = await tx
        .select({ id: bookings.id, status: bookings.status })
        .from(bookings)
        .where(and(eq(bookings.id, params.id), eq(bookings.agencyId, agencyId))).for('update');
      if (!existing) return NextResponse.json({ error: 'الحجز غير موجود' }, { status: 404 });

      // Set when this request cancels the booking — triggers a cascade that marks
      // its booking_lines 'cancelled' too, so the financial source-of-truth never
      // shows active line items under a cancelled booking (see booking-financials.ts).
      let cascadeCancelLines = false;

      // Enforce booking status state machine — cancelled and completed are terminal
      if (body['status'] !== undefined && body['status'] !== existing.status) {
        const prevStatus = existing.status;
        const newStatus  = body['status'] as string;
        // Block cancelling a booking that still has a live (non-cancelled) invoice.
        // Cancelling here would leave the invoice + its revenue journal posted while
        // the booking reads 'cancelled' (operational/ledger divergence). The proper
        // path is a refund (which unwinds COGS/AP/VAT and cancels the booking) or a
        // credit note for a paid invoice.
        if (newStatus === 'cancelled') {
          const [liveInvoice] = await tx
            .select({ id: invoices.id })
            .from(invoices)
            .where(and(
              eq(invoices.bookingId, params.id),
              eq(invoices.agencyId, agencyId),
              ne(invoices.status, 'cancelled'),
            ))
            .limit(1);
          if (liveInvoice) {
            return NextResponse.json(
              { error: 'لا يمكن إلغاء حجز مفوتر مباشرة. افتح الفاتورة لإصدار إشعار دائن أو معالجة الاسترداد.', code: 'BOOKING_INVOICED' },
              { status: 422 },
            );
          }
          cascadeCancelLines = true;
        }

        const ALLOWED_TRANSITIONS: Record<string, string[]> = {
          draft:     ['confirmed', 'cancelled'],
          confirmed: ['completed', 'cancelled'],
          completed: [],
          cancelled: [],
        };
        const allowed = ALLOWED_TRANSITIONS[prevStatus] ?? [];
        if (!allowed.includes(newStatus)) {
          return NextResponse.json(
            { error: `Cannot transition booking from '${prevStatus}' to '${newStatus}'` },
            { status: 422 },
          );
        }
      }

      // If financial or structural fields are being modified, check no invoice exists
      const hasSensitiveChanges = Object.keys(body).some(k => LOCKED_AFTER_INVOICE.has(k));
      if (hasSensitiveChanges) {
        const [existingInvoice] = await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.bookingId, params.id), eq(invoices.agencyId, agencyId)))
          .limit(1);
        if (existingInvoice) {
          return NextResponse.json(
            { error: 'لا يمكن تعديل تفاصيل الحجز بعد إصدار الفاتورة' },
            { status: 422 },
          );
        }
      }

      // Strip internal/auto-computed fields that callers should not set directly.
      // Financial totals (totalPriceHalalas, costPriceHalalas, profitHalalas) are
      // derived from booking_lines — they must only be updated via syncBookingTotalsFromLines().
      const STRIP = new Set([
        'id', 'agencyId', 'bookingNumber', 'paidHalalas', 'createdBy', 'createdAt',
        'totalPriceHalalas', 'costPriceHalalas', 'profitHalalas',
        'cancellationReason',
      ]);
      const patch: Record<string, unknown> = { updatedAt: now };
      for (const [k, v] of Object.entries(body)) {
        if (!STRIP.has(k)) patch[k] = v;
      }

      if (body['status'] === 'completed' && existing.status !== 'completed') {
        // Explicit operator confirmation completes delivery, independently of billing.
        await tx.update(bookingLines).set({ operationalStatus: 'completed', updatedAt: now })
          .where(and(eq(bookingLines.bookingId, params.id), eq(bookingLines.agencyId, agencyId), eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false)));
      }
      await tx
        .update(bookings)
        .set(patch as Partial<typeof bookings.$inferInsert>)
        .where(and(eq(bookings.id, params.id), eq(bookings.agencyId, agencyId)));

      if (cascadeCancelLines) {
        await tx
          .update(bookingLines)
          .set({ status: 'cancelled', operationalStatus: 'cancelled', cancelledAt: now, updatedAt: now })
          .where(and(
            eq(bookingLines.bookingId, params.id),
            eq(bookingLines.agencyId, agencyId),
            eq(bookingLines.status, 'active'),
          ));
      }
      return { existing, patch };
    });
    if (result instanceof NextResponse) return result;
    const { existing, patch } = result;

    const cancelled = existing.status !== 'cancelled' && patch['status'] === 'cancelled';
    await logAudit({
      agencyId, userId: uid, action: cancelled ? 'cancel' : 'update', resource: 'booking',
      resourceId: params.id,
      before: { status: existing.status },
      after: cancelled ? { ...patch, cancellationReason: typeof reason === 'string' ? reason.trim() : undefined } : patch,
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
