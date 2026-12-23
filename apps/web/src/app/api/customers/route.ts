import { NextResponse } from 'next/server';
import { eq, and, desc, count, sum, ilike, or, sql, inArray, ne } from 'drizzle-orm';
import { db } from '@/lib/db';
import { customers, bookings } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_AGENT_UP } from '@/lib/api-auth';
import { agencyModuleAllowsFeature, userHasFeature } from '@/lib/user-permissions';
import { logAudit } from '@/lib/audit';
import { BUYER_ADDRESS_ERROR_AR, readBuyerAddress } from '@/lib/buyer-address';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const { agencyId, role, permissions, enabledModules = null } = await verifyAuth(request);
    const canViewBalance = agencyModuleAllowsFeature(enabledModules, 'accounting') && userHasFeature(role, permissions, 'accounting');
    const url        = new URL(request.url);
    const search     = url.searchParams.get('q')          ?? undefined;
    const showAll    = url.searchParams.get('showAll')    === 'true';
    const page       = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1',  10) || 1);
    const pageSize   = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset     = (page - 1) * pageSize;

    const conditions = [eq(customers.agencyId, agencyId)];
    // By default, show only active customers; pass ?showAll=true for all
    if (!showAll) conditions.push(eq(customers.isActive, true));
    if (search) {
      const pattern = `%${search}%`;
      conditions.push(
        or(ilike(customers.nameAr, pattern), ilike(customers.nameEn, pattern), ilike(customers.phone, pattern))!,
      );
    }

    const [{ total }] = await db
      .select({ total: count(customers.id) })
      .from(customers)
      .where(and(...conditions));

    const rows = await db
      .select()
      .from(customers)
      .where(and(...conditions))
      .orderBy(desc(customers.createdAt))
      .limit(pageSize)
      .offset(offset);

    // Aggregate stats only for the returned page (not all customers)
    const customerIds = rows.map(c => c.id);
    const bookingStats = customerIds.length > 0
      ? await db
          .select({
            customerId:   bookings.customerId,
            bookingCount: count(bookings.id),
            totalSpent:   sum(bookings.totalPriceHalalas),
          })
          .from(bookings)
          .where(and(eq(bookings.agencyId, agencyId), inArray(bookings.customerId, customerIds), ne(bookings.status, 'cancelled')))
          .groupBy(bookings.customerId)
      : [];

    const statsMap = new Map(bookingStats.map(s => [s.customerId, s]));

    const result = rows.map(c => ({
      ...c,
      openingBalanceHalalas: canViewBalance ? c.openingBalanceHalalas : undefined,
      bookingCount:      statsMap.get(c.id)?.bookingCount ?? 0,
      totalSpentHalalas: Number(statsMap.get(c.id)?.totalSpent ?? 0),
    }));

    return NextResponse.json({
      customers: result,
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'customers_list_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { agencyId, role, uid, permissions, enabledModules = null } = await verifyAuth(request);
    assertRole(role, [...ROLES_AGENT_UP]);
    const body = await request.json() as {
      nameAr: string; nameEn?: string | null; phone?: string | null; email?: string | null;
      nationality?: string | null; nationalId?: string | null; passportNumber?: string | null;
      dateOfBirth?: string | null; notes?: string | null; openingBalanceHalalas?: number;
      vatNumber?: string | null; nationalAddress?: unknown;
    };
    if (!body.nameAr?.trim()) return NextResponse.json({ error: 'الاسم مطلوب' }, { status: 400 });
    const canManageBalance = agencyModuleAllowsFeature(enabledModules, 'accounting') && userHasFeature(role, permissions, 'accounting');
    if (body.openingBalanceHalalas && body.openingBalanceHalalas !== 0 && !canManageBalance) {
      return NextResponse.json({ error: 'لا تملك صلاحية تعديل الرصيد الافتتاحي' }, { status: 403 });
    }
    if (body.openingBalanceHalalas !== undefined &&
        (!Number.isInteger(body.openingBalanceHalalas) || body.openingBalanceHalalas < 0)) {
      return NextResponse.json({ error: 'الرصيد الافتتاحي غير صالح' }, { status: 400 });
    }
    let vatNumber: string | null = null;
    if (body.vatNumber != null) {
      if (typeof body.vatNumber !== 'string') return NextResponse.json({ error: 'الرقم الضريبي غير صالح' }, { status: 400 });
      const trimmed = body.vatNumber.trim();
      if (trimmed) {
        if (!/^3\d{14}$/.test(trimmed)) {
          return NextResponse.json({ error: 'الرقم الضريبي للعميل يجب أن يكون 15 خانة ويبدأ بـ 3' }, { status: 400 });
        }
        vatNumber = trimmed;
      }
    }
    const nationalAddress = readBuyerAddress(body.nationalAddress);
    if (body.nationalAddress != null && !nationalAddress) {
      return NextResponse.json({ error: BUYER_ADDRESS_ERROR_AR }, { status: 422 });
    }
    const id = crypto.randomUUID();

    const phone = body.phone?.trim() || null;
    const email = body.email?.trim() || null;
    const digits = phone?.replace(/[^0-9]/g, '');
    const row = await db.transaction(async tx => {
      if (vatNumber || digits || email) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`customer-contact:${agencyId}`}, 0))`);
        const [duplicate] = await tx.select({ id: customers.id }).from(customers)
          .where(and(eq(customers.agencyId, agencyId), or(
            vatNumber ? eq(customers.vatNumber, vatNumber) : undefined,
            digits ? sql`regexp_replace(${customers.phone}, '[^0-9]', '', 'g') = ${digits}` : undefined,
            email ? sql`lower(trim(${customers.email})) = ${email.toLowerCase()}` : undefined,
          ))).limit(1);
        if (duplicate) return null;
      }
      const [created] = await tx.insert(customers).values({
      id, agencyId,
      nameAr:                body.nameAr.trim(),
      nameEn:                body.nameEn?.trim() ?? null,
      phone,
      email,
      nationality:           body.nationality ?? null,
      nationalId:            body.nationalId ?? null,
      passportNumber:        body.passportNumber ?? null,
      dateOfBirth:           body.dateOfBirth ?? null,
      notes:                 body.notes ?? null,
      openingBalanceHalalas: body.openingBalanceHalalas ?? 0,
      vatNumber,
      nationalAddress,
      }).returning();
      return created;
    });
    if (!row) return NextResponse.json({
      code: 'CUSTOMER_DUPLICATE',
      error: 'يوجد عميل بنفس الجوال أو البريد الإلكتروني أو الرقم الضريبي. اختر العميل الموجود من قائمة العملاء.',
    }, { status: 409 });
    await logAudit({ agencyId, userId: uid, action: 'create', resource: 'customer', resourceId: id, after: { nameAr: row.nameAr } });
    return NextResponse.json({
      success: true,
      id,
      customer: row,
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    const cause = err instanceof Error
      ? (err as Error & { cause?: unknown }).cause
      : undefined;
    const databaseError = cause && typeof cause === 'object'
      ? cause as Record<string, unknown>
      : undefined;
    console.error(JSON.stringify({
      event:      'customer_create_failed',
      errorName:  err instanceof Error ? err.name : typeof err,
      code:       typeof databaseError?.['code'] === 'string' ? databaseError['code'] : undefined,
      table:      typeof databaseError?.['table'] === 'string' ? databaseError['table'] : undefined,
      column:     typeof databaseError?.['column'] === 'string' ? databaseError['column'] : undefined,
      constraint: typeof databaseError?.['constraint'] === 'string' ? databaseError['constraint'] : undefined,
      routine:    typeof databaseError?.['routine'] === 'string' ? databaseError['routine'] : undefined,
    }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
