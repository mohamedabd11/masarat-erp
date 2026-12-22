import { bookingVat, bookingRates } from '@/lib/booking-vat';
import { NextResponse } from 'next/server';
import { eq, and, asc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bookings, bookingLines } from '@/lib/schema';
import type { VatCategory } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { lockBookingForLineChange, syncBookingTotalsFromLines } from '@/lib/booking-financials';
import { lockActiveSupplier, parseSupplierId } from '@/lib/supplier-link';
import { bookingVisibility, presentBookingData } from '@/lib/booking-visibility';

const VALID_SERVICE_TYPES = new Set([
  'flight', 'hotel', 'package', 'umrah', 'hajj',
  'insurance', 'visa', 'transport', 'custom',
]);
const VALID_VAT_CATEGORIES = new Set<string>(['S', 'Z', 'E', 'O']);
const VALID_REVENUE_MODELS  = new Set<string>(['agent', 'principal']);
const VALID_OP_STATUSES     = new Set<string>(['pending', 'confirmed', 'ticketed', 'issued', 'cancelled']);

export async function GET(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);

    const [booking] = await db.select({ id: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.id, params.id), eq(bookings.agencyId, agencyId)))
      .limit(1);
    if (!booking) return NextResponse.json({ error: 'الحجز غير موجود' }, { status: 404 });

    const lines = await db.select().from(bookingLines)
      .where(and(eq(bookingLines.bookingId, params.id), eq(bookingLines.agencyId, agencyId)))
      .orderBy(asc(bookingLines.sortOrder), asc(bookingLines.createdAt));

    return NextResponse.json({ lines: presentBookingData(lines, bookingVisibility(role, permissions)) });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError)
      return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);

    const body = await request.json() as {
      serviceType:              string;
      description:              string;
      quantity?:                number;
      unitCostHalalas?:         number;
      unitPriceExclVatHalalas?: number;
      vatCategory?:             string;
      vatRateBps?:              number;
      revenueModel?:            string;
      revenueAccountCode?:      string;
      costAccountCode?:         string;
      supplierId?:              string;
      supplierName?:            string;
      operationalStatus?:       string;
      pnrReference?:            string;
      voucherNumber?:           string;
      sortOrder?:               number;
      notes?:                   string;
    };

    // ── Validation ───────────────────────────────────────────────────────────
    if (!body.serviceType || !VALID_SERVICE_TYPES.has(body.serviceType)) {
      return NextResponse.json({ error: `serviceType غير صالح. القيم المقبولة: ${[...VALID_SERVICE_TYPES].join('|')}` }, { status: 400 });
    }
    if (!body.description?.trim()) {
      return NextResponse.json({ error: 'description مطلوب' }, { status: 400 });
    }
    if (body.unitPriceExclVatHalalas === undefined || body.unitPriceExclVatHalalas < 0) {
      return NextResponse.json({ error: 'unitPriceExclVatHalalas مطلوب ويجب أن يكون >= 0' }, { status: 400 });
    }

    const quantity   = body.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      return NextResponse.json({ error: 'quantity يجب أن يكون عدداً صحيحاً >= 1' }, { status: 400 });
    }

    const vatCategory = (body.vatCategory ?? 'S') as VatCategory;
    if (!VALID_VAT_CATEGORIES.has(vatCategory)) {
      return NextResponse.json({ error: 'vatCategory يجب أن يكون S|Z|E|O' }, { status: 400 });
    }

    const revenueModel = body.revenueModel ?? 'agent';
    if (!VALID_REVENUE_MODELS.has(revenueModel)) {
      return NextResponse.json({ error: 'revenueModel يجب أن يكون agent أو principal' }, { status: 400 });
    }

    const opStatus = body.operationalStatus ?? 'pending';
    if (!VALID_OP_STATUSES.has(opStatus)) {
      return NextResponse.json({ error: `operationalStatus غير صالح. القيم: ${[...VALID_OP_STATUSES].join('|')}` }, { status: 400 });
    }

    const unitCost    = body.unitCostHalalas ?? 0;
    const unitPrice   = body.unitPriceExclVatHalalas;
    const totalCost   = unitCost  * quantity;
    const totalPrice  = unitPrice * quantity;
    if (![unitCost, unitPrice, totalCost, totalPrice].every(n => Number.isSafeInteger(n) && n >= 0)
        || quantity > 2_147_483_647) {
      return NextResponse.json({ error: 'مبالغ البند أو الكمية غير صالحة' }, { status: 400 });
    }

    return await db.transaction(async (tx) => {
      const booking = await lockBookingForLineChange(tx, params.id, agencyId, 'add');
      // ── Calculations ─────────────────────────────────────────────────────────
      const expectedRate = booking.registered && vatCategory === 'S' ? booking.rate * 100 : 0;
      const vatRateBps = body.vatRateBps ?? expectedRate;
      if (vatRateBps !== expectedRate || !bookingRates.has(vatRateBps)) {
        return NextResponse.json({ error: 'معدل الضريبة لا يطابق الفئة أو إعدادات المنشأة' }, { status: 400 });
      }
      const vatHalalas = bookingVat(totalPrice, totalCost, revenueModel, vatRateBps);
      if (!Number.isSafeInteger(totalPrice + vatHalalas)) {
        return NextResponse.json({ error: 'إجمالي البند يتجاوز النطاق الآمن' }, { status: 400 });
      }

      const id = crypto.randomUUID();
      const supplierId = parseSupplierId(body.supplierId);
      const supplier = supplierId ? await lockActiveSupplier(tx, agencyId, supplierId) : null;
      await tx.insert(bookingLines).values({
        id,
        bookingId:                 params.id,
        agencyId,
        serviceType:               body.serviceType,
        description:               body.description.trim(),
        supplierId,
        supplierName:              supplier?.nameAr ?? body.supplierName ?? null,
        quantity,
        unitCostHalalas:           unitCost,
        totalCostHalalas:          totalCost,
        unitPriceExclVatHalalas:   unitPrice,
        totalPriceExclVatHalalas:  totalPrice,
        vatCategory,
        vatRateBps,
        vatHalalas,
        revenueModel,
        revenueAccountCode:        body.revenueAccountCode ?? null,
        costAccountCode:           body.costAccountCode    ?? null,
        operationalStatus:         opStatus,
        pnrReference:              body.pnrReference  ?? null,
        voucherNumber:             body.voucherNumber  ?? null,
        isLegacy:                  false,
        status:                    'active',
        refundHalalas:             0,
        sortOrder:                 body.sortOrder ?? 0,
        notes:                     body.notes ?? null,
      });
      // Keep booking aggregate totals in sync with lines (canonical layer)
      await syncBookingTotalsFromLines(params.id, agencyId, tx);

      return NextResponse.json({
        success: true,
        id,
        vatHalalas,
        totalPriceExclVatHalalas: totalPrice,
        totalInclVatHalalas: totalPrice + vatHalalas,
      });
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError)
      return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
