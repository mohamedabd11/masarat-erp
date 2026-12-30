import { NextResponse } from 'next/server';
import { eq, and, desc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { exchangeRates, auditLog } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { rateProvenance } from '@/lib/fx-provenance';
import { isIsoDateOnly, normalizeCurrencyCode, storedExchangeRate } from '@/lib/fx';

// GET /api/banking/rates?currency=USD&toCurrency=SAR
// Returns all stored rates (latest first), optionally filtered by fromCurrency.
export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    const url      = new URL(request.url);
    const currency = url.searchParams.get('currency')?.toUpperCase();
    const to       = url.searchParams.get('toCurrency')?.toUpperCase() ?? 'SAR';

    const conditions = [eq(exchangeRates.agencyId, agencyId), eq(exchangeRates.toCurrency, to)];
    if (currency) conditions.push(eq(exchangeRates.fromCurrency, currency));

    const rows = await db.select().from(exchangeRates)
      .where(and(...conditions))
      .orderBy(desc(exchangeRates.effectiveDate));

    const sources = await rateProvenance(agencyId, rows);
    const evidence = (row: typeof rows[number]) => sources.get(row.id) ?? { source: 'unrecorded', recordedAt: null };
    if (url.searchParams.get('view') === 'stored') return NextResponse.json({ rates: rows.map(row => ({ ...row, ...evidence(row) })), providerConnected: false });

    // Express the stored rate (× 10000) back as a decimal for the caller
    const rates = rows.map((r: typeof rows[number]) => ({
      ...evidence(r),
      createdAt: r.createdAt,
      id:            r.id,
      fromCurrency:  r.fromCurrency,
      toCurrency:    r.toCurrency,
      rate:          r.rate / 10000,        // e.g. 3.75
      storedRate:    r.rate,                // raw value for debugging
      buyRate:       (r.buyRate ?? r.rate) / 10000,
      sellRate:      (r.sellRate ?? r.rate) / 10000,
      nameAr:        r.nameAr,
      nameEn:        r.nameEn,
      symbol:        r.symbol,
      isActive:      r.isActive,
      effectiveDate: r.effectiveDate,
    }));

    return NextResponse.json({ rates });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as {
      fromCurrency: string; toCurrency?: string; rate: number; effectiveDate: string;
      buyRate?: number; sellRate?: number; nameAr?: string; nameEn?: string; symbol?: string;
    };
    if (!body.fromCurrency || body.rate == null || !body.effectiveDate) {
      return NextResponse.json({ error: 'بيانات ناقصة' }, { status: 400 });
    }
    const fromCurrency = normalizeCurrencyCode(body.fromCurrency);
    const toCurrency = normalizeCurrencyCode(body.toCurrency ?? 'SAR');
    if (!fromCurrency || !toCurrency || fromCurrency === toCurrency) {
      return NextResponse.json({ error: 'رموز العملات غير صالحة' }, { status: 400 });
    }
    const storedRate = storedExchangeRate(body.rate);
    const buyRate = body.buyRate === undefined ? null : storedExchangeRate(body.buyRate);
    const sellRate = body.sellRate === undefined ? null : storedExchangeRate(body.sellRate);
    if (storedRate === null || (body.buyRate !== undefined && buyRate === null) || (body.sellRate !== undefined && sellRate === null)) {
      return NextResponse.json({ error: 'أحد أسعار الصرف غير صالح' }, { status: 400 });
    }
    if (!isIsoDateOnly(body.effectiveDate)) {
      return NextResponse.json({ error: 'تاريخ غير صالح' }, { status: 400 });
    }
    const id = crypto.randomUUID();
    await db.transaction(async (tx) => {
      await tx.insert(exchangeRates).values({
        id, agencyId, fromCurrency, toCurrency,
        rate: storedRate, buyRate, sellRate, effectiveDate: body.effectiveDate,
        nameAr: typeof body.nameAr === 'string' ? body.nameAr.trim().slice(0, 100) || null : null,
        nameEn: typeof body.nameEn === 'string' ? body.nameEn.trim().slice(0, 100) || null : null,
        symbol: typeof body.symbol === 'string' ? body.symbol.trim().slice(0, 12) || null : null,
      });
      await tx.insert(auditLog).values({ id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'exchange_rate', resourceId: id,
        after: { source: 'manual', rate: storedRate, effectiveDate: body.effectiveDate } });
    });
    return NextResponse.json({ success: true, id });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
