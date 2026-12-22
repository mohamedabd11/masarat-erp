import { NextResponse } from 'next/server';
import { eq, and, or, sql } from 'drizzle-orm';
import type { Tx } from '@/lib/db';
import { withAgencyContext } from '@/lib/db-context';
import { quotes, bookings, bookingLines, agencies, customers, type Quote } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP } from '@/lib/api-auth';
import { bookingRates, bookingVat } from '@/lib/booking-vat';
import { getNextBookingNumber } from '@/lib/invoice-counter';
import { logAudit } from '@/lib/audit';
import { isQuoteExpired } from '@/lib/quote-presentation';
import { todayIsoDate } from '@/lib/report-dates';

const CONVERTIBLE_STATUSES = new Set(['accepted', 'approved', 'sent']);

class QuoteCustomerRequired extends BusinessError {
  constructor() {
    super('اختر سجل العميل لتحويل عرض السعر إلى حجز', 422);
  }
}

async function readCustomerSelection(request: Request): Promise<string | undefined> {
  const raw = await request.text();
  if (!raw.trim()) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new BusinessError('بيانات تحويل عرض السعر غير صالحة');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BusinessError('بيانات تحويل عرض السعر غير صالحة');
  }
  if (!('customerId' in body)) return undefined;
  if (typeof body.customerId !== 'string' || !body.customerId.trim()) {
    throw new BusinessError('معرّف العميل غير صالح');
  }
  return body.customerId.trim();
}

async function resolveQuoteCustomer(tx: Tx, quote: Quote, selectedCustomerId?: string) {
  const customerId = selectedCustomerId ?? quote.customerId;
  const digits = quote.customerPhone?.replace(/[^0-9]/g, '');
  const email = quote.customerEmail?.trim().toLowerCase();
  // A legacy quote can identify a customer by contact details when exactly one
  // record matches. Conflicting or shared contacts require an explicit choice.
  const match = customerId ? eq(customers.id, customerId) : or(
    digits ? sql`regexp_replace(${customers.phone}, '[^0-9]', '', 'g') = ${digits}` : undefined,
    email ? sql`lower(trim(${customers.email})) = ${email}` : undefined,
  );
  if (!match) throw new QuoteCustomerRequired();

  const matches = await tx.select({
    id: customers.id, nameAr: customers.nameAr, nameEn: customers.nameEn,
    phone: customers.phone, isActive: customers.isActive,
  }).from(customers)
    .where(and(eq(customers.agencyId, quote.agencyId), match))
    .limit(2).for('share');
  const [customer] = matches;
  if (!customer?.isActive || matches.length !== 1) {
    if (selectedCustomerId) throw new BusinessError('العميل غير متاح لهذه الوكالة', 422);
    throw new QuoteCustomerRequired();
  }
  return customer;
}

function quoteLineTax(quote: Quote, agency: Pick<typeof agencies.$inferSelect, 'isVatRegistered' | 'vatRate'>) {
  const { totalHalalas, subtotalHalalas, vatHalalas } = quote;
  const vatRateBps = agency.isVatRegistered ? (agency.vatRate ?? 15) * 100 : 0;
  const vatCategory = agency.isVatRegistered ? 'S' as const : 'O' as const;
  const invalidTax = () => new BusinessError('مبالغ عرض السعر أو الضريبة لا تطابق إعدادات الوكالة الحالية. يلزم مراجعة عرض السعر', 422);
  if (![totalHalalas, subtotalHalalas, vatHalalas].every(n => Number.isSafeInteger(n) && n >= 0)
      || totalHalalas === 0 || !bookingRates.has(vatRateBps)) throw invalidTax();

  // Older rows only stored gross. Migration defaults left both component
  // amounts at zero. Keep the stored split on quotes that recorded it.
  let base = subtotalHalalas;
  let vat = vatHalalas;
  if (base === 0 && vat === 0) {
    const divisor = BigInt(10_000 + vatRateBps);
    vat = Number((BigInt(totalHalalas) * BigInt(vatRateBps) + divisor / 2n) / divisor);
    base = totalHalalas - vat;
  }
  // Invoice issuance validates the canonical line against current agency VAT.
  if (base + vat !== totalHalalas || vat !== bookingVat(base, 0, 'principal', vatRateBps)) {
    throw invalidTax();
  }
  return { base, vat, vatRateBps, vatCategory };
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_AGENT_UP]);
    const selectedCustomerId = await readCustomerSelection(request);

    const result = await withAgencyContext(agencyId, async (tx) => {
      const [quote] = await tx.select().from(quotes)
        .where(and(eq(quotes.id, params.id), eq(quotes.agencyId, agencyId))).for('update');
      if (!quote) throw new BusinessError('عرض السعر غير موجود', 404);
      if (quote.status === 'converted' || quote.convertedToBookingId) {
        throw new BusinessError('تم تحويل عرض السعر بالفعل', 409);
      }
      if (!CONVERTIBLE_STATUSES.has(quote.status)) {
        throw new BusinessError(`لا يمكن تحويل عرض السعر بحالة '${quote.status}'. يجب أن تكون الحالة مقبولة أو مُرسلة`, 422);
      }
      if (isQuoteExpired(quote.validUntil)) throw new BusinessError('انتهت صلاحية عرض السعر. أنشئ عرضًا جديدًا قبل التحويل', 422);

      const [agency] = await tx.select({ isVatRegistered: agencies.isVatRegistered, vatRate: agencies.vatRate })
        .from(agencies).where(eq(agencies.id, agencyId));
      if (!agency) throw new BusinessError('الوكالة غير موجودة', 404);
      const { base, vat, vatRateBps, vatCategory } = quoteLineTax(quote, agency);
      const customer = await resolveQuoteCustomer(tx, quote, selectedCustomerId);

      const items = Array.isArray(quote.items) ? quote.items : [];
      const totalPriceHalalas = quote.totalHalalas;
      const primaryServiceType = typeof items[0]?.serviceType === 'string' ? items[0].serviceType : 'custom';
      const costs = items.map(item => Number(item?.costHalalas ?? item?.cost ?? 0));
      const costPriceHalalas = costs.reduce((sum, cost) => sum + cost, 0);
      if (![...costs, costPriceHalalas].every(cost => Number.isSafeInteger(cost) && cost >= 0)) {
        throw new BusinessError('تكلفة عرض السعر غير صالحة', 422);
      }
      const now = new Date();
      const bookingNumber = await getNextBookingNumber(agencyId, Number(todayIsoDate(now).slice(0, 4)), tx);
      const bookingId = crypto.randomUUID();

      await tx.insert(bookings).values({
        id:               bookingId,
        agencyId,
        bookingNumber,
        serviceType:      primaryServiceType,
        customerId:       customer.id,
        customerNameAr:   customer.nameAr,
        customerNameEn:   customer.nameEn,
        customerPhone:    customer.phone,
        status:           'confirmed',
        totalPriceHalalas,
        costPriceHalalas,
        profitHalalas:    base - costPriceHalalas,
        paidHalalas:      0,
        notes:            quote.notes ?? null,
        details:          { sourceQuoteId: quote.id, items, vatAmount: vat },
        createdBy:        uid,
      });

      // Invoicing and accounting use the canonical booking line.
      await tx.insert(bookingLines).values({
        id:                       crypto.randomUUID(),
        bookingId,
        agencyId,
        serviceType:              primaryServiceType,
        description:              `تحويل من عرض سعر رقم ${quote.quoteNumber}`,
        supplierId:               null,
        supplierName:             null,
        quantity:                 1,
        unitCostHalalas:          costPriceHalalas,
        totalCostHalalas:         costPriceHalalas,
        unitPriceExclVatHalalas:  base,
        totalPriceExclVatHalalas: base,
        vatCategory,
        vatRateBps,
        vatHalalas:               vat,
        // Default to 'principal' (matches the booking GET default). The agent
        // model with cost=0 would misclassify the full gross sale as pure
        // commission, understating revenue and COGS. A real agent quote can be
        // refined via POST /api/bookings/:id/lines after conversion.
        revenueModel:             'principal',
        revenueAccountCode:       null,
        costAccountCode:          null,
        operationalStatus:        'pending',
        pnrReference:             null,
        voucherNumber:            null,
        isLegacy:                 false,
        status:                   'active',
        refundHalalas:            0,
        sortOrder:                1,
        notes:                    null,
      });

      await tx.update(quotes)
        .set({
          customerId:           customer.id,
          status:               'converted',
          convertedToBookingId: bookingId,
          convertedAt:          now,
          updatedAt:            now,
        })
        .where(and(eq(quotes.id, params.id), eq(quotes.agencyId, agencyId)));

      return { bookingId, bookingNumber, totalPriceHalalas };
    });

    await logAudit({
      agencyId, userId: uid, action: 'create', resource: 'booking',
      resourceId: result.bookingId,
      after: { sourceQuoteId: params.id, bookingNumber: result.bookingNumber, totalPriceHalalas: result.totalPriceHalalas },
    });

    return NextResponse.json({ bookingId: result.bookingId });
  } catch (err) {
    if (err instanceof QuoteCustomerRequired) {
      return NextResponse.json({ error: err.message, code: 'QUOTE_CUSTOMER_REQUIRED' }, { status: err.status });
    }
    if (err instanceof ApiAuthError || err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(JSON.stringify({ event: 'quote_convert_failed', error: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
