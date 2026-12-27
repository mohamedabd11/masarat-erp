import { postOnce } from '@/lib/post-once';
import { postCustomerOpening, assertOpeningAccess, type OpeningInput } from '@/lib/customer-opening';
import { NextResponse } from 'next/server';
import { eq, and, desc, count, ilike, or, sql, ne, getTableColumns } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { db } from '@/lib/db';
import { customers, bookings } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP, authCanAccessFeature } from '@/lib/api-auth';
import { agencyModuleAllowsFeature, userHasFeature } from '@/lib/user-permissions';
import { logAudit } from '@/lib/audit';
import { BUYER_ADDRESS_ERROR_AR, readBuyerAddress } from '@/lib/buyer-address';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const auth = await verifyAuth(request);
    const { agencyId } = auth;
    const canViewBalance = authCanAccessFeature(auth, 'accounting');
    const url = new URL(request.url), search = (url.searchParams.get('q') ?? '').trim().slice(0,150);
    const showAll = url.searchParams.get('showAll') === 'true';
    const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1',10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE,Math.max(1,parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE),10) || DEFAULT_PAGE_SIZE));
    const sort = url.searchParams.get('sort') ?? 'newest', tier = url.searchParams.get('tier') ?? 'all';
    if (!['newest','bookings','spent'].includes(sort) || !['all','standard'].includes(tier) || !Number.isSafeInteger((page-1)*pageSize)) throw new BusinessError('نطاق القائمة أو الترتيب غير صالح',400);
    const conditions = [eq(customers.agencyId,agencyId)];
    if (!showAll) conditions.push(eq(customers.isActive,true));
    if (search) {
      const term = '%' + search.replace(/[\\%_]/g,'\\$&') + '%';
      conditions.push(or(ilike(customers.nameAr,term),ilike(customers.nameEn,term),ilike(customers.phone,term),ilike(customers.email,term))!);
    }
    return await readForAgency(agencyId,async tx=>{
      const stats = tx.select({ customerId:bookings.customerId, bookingCount:count().as('booking_count'), spent:sql<string>`coalesce(sum(${bookings.totalPriceHalalas}),0)::text`.as('spent') })
        .from(bookings).where(and(eq(bookings.agencyId,agencyId),ne(bookings.status,'cancelled'))).groupBy(bookings.customerId).as('booking_stats');
      const bookingCount = sql<number>`coalesce(${stats.bookingCount},0)::int`, spent = sql<string>`coalesce(${stats.spent},'0')`;
      const scope = () => tx.select({ ...getTableColumns(customers), bookingCount:bookingCount.as('booking_count'), totalSpentHalalas:spent.as('total_spent_halalas') }).from(customers)
        .leftJoin(stats,eq(stats.customerId,customers.id)).where(and(...conditions));
      const filtered = scope().as('filtered_customers');
      const [summary] = await tx.select({ total:count(), active:sql<number>`count(*) filter(where ${filtered.isActive})::int`,
        totalSpentHalalas:sql<string>`coalesce(sum(${filtered.totalSpentHalalas}::bigint),0)::text`,
        bookingCount:sql<string>`coalesce(sum(${filtered.bookingCount}),0)::text` }).from(filtered);
      const order = sort === 'bookings' ? desc(bookingCount) : sort === 'spent' ? sql`${spent}::bigint desc` : desc(customers.createdAt);
      const rows = await scope().orderBy(order,desc(customers.createdAt),desc(customers.id)).limit(pageSize).offset((page-1)*pageSize);
      const total = Number(summary?.total ?? 0), totalSpent = Number(summary?.totalSpentHalalas ?? 0);
      return NextResponse.json({ customers:rows.map(c=>({...c,totalSpentHalalas:Number(c.totalSpentHalalas),openingBalanceHalalas:canViewBalance?c.openingBalanceHalalas:undefined})),
        pagination:{page,pageSize,total,totalPages:Math.ceil(total/pageSize)},
        summary:{total,active:Number(summary?.active??0),bookingCount:Number(summary?.bookingCount??0),totalSpentHalalas:totalSpent,averageSpentHalalas:total?totalSpent/total:0} });
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message, ...('code' in err ? {code:err.code}: {}) }, { status: err.status });
    console.error(JSON.stringify({ event: 'customers_list_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const auth = await verifyAuth(request);
    const { agencyId, role, uid, permissions, enabledModules = null } = auth;
    assertRole(role, [...ROLES_AGENT_UP]);
    const body = await request.json() as {
      nameAr: string; nameEn?: string | null; phone?: string | null; email?: string | null;
      nationality?: string | null; nationalId?: string | null; passportNumber?: string | null;
      dateOfBirth?: string | null; notes?: string | null; openingBalanceHalalas?: number;
      vatNumber?: string | null; nationalAddress?: unknown; idempotencyKey?:string; opening?:OpeningInput;
    };
    if (!body.nameAr?.trim()) return NextResponse.json({ error: 'الاسم مطلوب' }, { status: 400 });
    const canManageBalance = agencyModuleAllowsFeature(enabledModules, 'accounting') && userHasFeature(role, permissions, 'accounting');
    if (body.openingBalanceHalalas && body.openingBalanceHalalas !== 0 && !canManageBalance) {
      return NextResponse.json({ error: 'لا تملك صلاحية تعديل الرصيد الافتتاحي' }, { status: 403 });
    }
    if (body.openingBalanceHalalas !== undefined &&
        (!Number.isSafeInteger(body.openingBalanceHalalas) || body.openingBalanceHalalas < 0)) {
      return NextResponse.json({ error: 'الرصيد الافتتاحي غير صالح' }, { status: 400 });
    }
    if(body.openingBalanceHalalas){assertOpeningAccess(auth);if(!body.idempotencyKey||!body.opening)throw new BusinessError('الرصيد غير الصفري يتطلب مستند ترحيل بتاريخ ومرجع وحساب مقابل واعتماد صريح',400);}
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
    const create = async (tx: import('@/lib/db').Tx) => {
      if (vatNumber || digits || email) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`customer-contact:${agencyId}`}, 0))`);
        const [duplicate] = await tx.select({ id: customers.id }).from(customers)
          .where(and(eq(customers.agencyId, agencyId), or(
            vatNumber ? eq(customers.vatNumber, vatNumber) : undefined,
            digits ? sql`regexp_replace(${customers.phone}, '[^0-9]', '', 'g') = ${digits}` : undefined,
            email ? sql`lower(trim(${customers.email})) = ${email.toLowerCase()}` : undefined,
          ))).limit(1);
        if (duplicate) { const error = new BusinessError('يوجد عميل بنفس الجوال أو البريد الإلكتروني أو الرقم الضريبي. اختر العميل الموجود من قائمة العملاء.',409);Object.assign(error,{code:'CUSTOMER_DUPLICATE'});throw error; }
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
      openingBalanceHalalas: 0,
      vatNumber,
      nationalAddress,
      }).returning();
      if(body.openingBalanceHalalas) await postCustomerOpening(tx,auth,id,{...body.opening,amountHalalas:body.openingBalanceHalalas,expectedUpdatedAt:created!.updatedAt.toISOString()});
      const [saved] = body.openingBalanceHalalas ? await tx.select().from(customers).where(and(eq(customers.id,id),eq(customers.agencyId,agencyId))) : [created];
      return {customer:saved!};
    };
    const intent={...body,createdByUid:uid};
    const result = body.idempotencyKey ? await postOnce(agencyId,'createCustomer',intent,create) : {result:await db.transaction(create),replayed:false};
    const row=result.result.customer;
    if (!row) return NextResponse.json({
      code: 'CUSTOMER_DUPLICATE',
      error: 'يوجد عميل بنفس الجوال أو البريد الإلكتروني أو الرقم الضريبي. اختر العميل الموجود من قائمة العملاء.',
    }, { status: 409 });
    if(!result.replayed) await logAudit({ agencyId, userId: uid, action: 'create', resource: 'customer', resourceId: id, after: { nameAr: row.nameAr } });
    return NextResponse.json({
      success: true,
      id:row.id,
      customer: row,
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message, ...('code' in err ? {code:err.code}: {}) }, { status: err.status });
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
