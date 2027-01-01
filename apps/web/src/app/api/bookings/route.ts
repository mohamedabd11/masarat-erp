import { NextResponse } from 'next/server';
import { eq, and, desc, count, sql, ilike, or } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { isIsoDate } from '@/lib/hr-validation';
import { bookings, invoices, customers } from '@/lib/schema';
import { verifyAuth, authCanAccessFeature, ApiAuthError, BusinessError } from '@/lib/api-auth';
import { bookingVisibility, presentBookingData } from '@/lib/booking-visibility';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const auth = await verifyAuth(request);
    const { agencyId, role, permissions } = auth;
    const canViewInvoices = authCanAccessFeature(auth, 'invoices');
    const canViewCustomers = authCanAccessFeature(auth, 'customers');
    const url        = new URL(request.url);
    const status     = url.searchParams.get('status')     ?? undefined;
    const type       = url.searchParams.get('type')       ?? undefined;
    const customTypeId = url.searchParams.get('customTypeId') ?? undefined;
    const customerId = url.searchParams.get('customerId') ?? undefined;
    const page       = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
    const pageSize   = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset     = (page - 1) * pageSize;

    const conditions = [eq(bookings.agencyId, agencyId)];
    if (type)       conditions.push(eq(bookings.serviceType, type));
    if (customTypeId) conditions.push(eq(bookings.customTypeId, customTypeId));
    if (customerId) conditions.push(eq(bookings.customerId, customerId));

    // Left join invoices so each booking carries hasInvoice + invoiceId
    const q = (url.searchParams.get('q') ?? '').trim().slice(0,150);
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if ((from && !isIsoDate(from)) || (to && !isIsoDate(to)) || (from && to && from > to) || !Number.isSafeInteger(offset)) throw new BusinessError('نطاق البحث أو التاريخ غير صالح',400);
    if (q) {
      const pattern = '%' + q.replace(/[\\%_]/g,'\\$&') + '%';
      conditions.push(or(ilike(bookings.bookingNumber,pattern),ilike(bookings.id,pattern),ilike(bookings.customerNameAr,pattern),ilike(bookings.customerNameEn,pattern),ilike(bookings.customerPhone,pattern),ilike(bookings.notes,pattern))!);
    }
    if (from) conditions.push(sql`((${bookings.createdAt} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date >= ${from}::date`);
    if (to) conditions.push(sql`((${bookings.createdAt} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Riyadh')::date <= ${to}::date`);
    const listConditions = [...conditions];
    if (status) listConditions.push(eq(bookings.status,status));
    if (url.searchParams.get('view') === 'service-distribution') {
      const serviceTypes = await readForAgency(agencyId, tx => tx.select({
        serviceType: bookings.serviceType, customTypeName: bookings.customTypeName, count: count(),
      }).from(bookings).where(and(...listConditions)).groupBy(bookings.serviceType, bookings.customTypeName));
      return NextResponse.json({ serviceTypes });
    }

    const { rows, totals } = await readForAgency(agencyId,async tx=>{
      const [totals] = await tx.select({
        total:count(bookings.id),
        filtered:sql<number>`count(*) FILTER (WHERE ${status ? eq(bookings.status,status) : sql`true`})::int`,
        revenue:sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) FILTER (WHERE ${bookings.status} <> 'cancelled'),0)::text`,
        paid:sql<string>`coalesce(sum(${bookings.paidHalalas}) FILTER (WHERE ${bookings.status} <> 'cancelled'),0)::text`,
        linkedActiveCount:sql<number>`count(*) FILTER (WHERE ${bookings.status} <> 'cancelled' and ${customers.isActive} = true)::int`,
        linkedActiveValue:sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) FILTER (WHERE ${bookings.status} <> 'cancelled' and ${customers.isActive} = true),0)::text`,
        linkedInactiveCount:sql<number>`count(*) FILTER (WHERE ${bookings.status} <> 'cancelled' and ${customers.isActive} = false)::int`,
        linkedInactiveValue:sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) FILTER (WHERE ${bookings.status} <> 'cancelled' and ${customers.isActive} = false),0)::text`,
        unlinkedCount:sql<number>`count(*) FILTER (WHERE ${bookings.status} <> 'cancelled' and ${customers.id} is null)::int`,
        unlinkedValue:sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) FILTER (WHERE ${bookings.status} <> 'cancelled' and ${customers.id} is null),0)::text`,
        cancelledValue:sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) FILTER (WHERE ${bookings.status} = 'cancelled'),0)::text`,
        draft:sql<number>`count(*) FILTER (WHERE ${bookings.status} = 'draft')::int`,
        confirmed:sql<number>`count(*) FILTER (WHERE ${bookings.status} = 'confirmed')::int`,
        completed:sql<number>`count(*) FILTER (WHERE ${bookings.status} = 'completed')::int`,
        cancelled:sql<number>`count(*) FILTER (WHERE ${bookings.status} = 'cancelled')::int`,
      }).from(bookings).leftJoin(customers,and(eq(customers.id,bookings.customerId),eq(customers.agencyId,agencyId))).where(and(...conditions));
    const rows = await tx
      .select({
        // all booking columns
        id:                bookings.id,
        agencyId:          bookings.agencyId,
        bookingNumber:     bookings.bookingNumber,
        serviceType:       bookings.serviceType,
        customTypeId:      bookings.customTypeId,
        customTypeName:    bookings.customTypeName,
        customerId:        bookings.customerId,
        linkedCustomerActive: customers.isActive,
        customerNameAr:    bookings.customerNameAr,
        customerNameEn:    bookings.customerNameEn,
        customerPhone:     bookings.customerPhone,
        status:            bookings.status,
        totalPriceHalalas: bookings.totalPriceHalalas,
        costPriceHalalas:  bookings.costPriceHalalas,
        profitHalalas:     bookings.profitHalalas,
        paidHalalas:       bookings.paidHalalas,
        currency:          bookings.currency,
        notes:             bookings.notes,
        details:           bookings.details,
        journalEntryId:    bookings.journalEntryId,
        createdBy:         bookings.createdBy,
        createdAt:         bookings.createdAt,
        updatedAt:         bookings.updatedAt,
        // invoice info
        invoiceId:         invoices.id,
        invoiceNumber:     invoices.invoiceNumber,
        invoiceStatus:     invoices.status,
        invoiceTotalHalalas: invoices.totalHalalas,
        invoicePaidHalalas: invoices.paidHalalas,
        invoiceCreditedHalalas: invoices.creditedHalalas,
      })
      .from(bookings)
      .leftJoin(invoices, and(
        eq(invoices.bookingId, bookings.id),
        eq(invoices.agencyId, agencyId),
        sql`${invoices.type} IN ('380','388')`,
      ))
      .leftJoin(customers,and(eq(customers.id,bookings.customerId),eq(customers.agencyId,agencyId)))
      .where(and(...listConditions))
      .orderBy(desc(bookings.createdAt), desc(bookings.id))
      .limit(pageSize)
      .offset(offset);

      return {rows,totals:totals!};
    });
    const total = Number(totals.filtered);

    // Map to add hasInvoice flag
    const enriched = rows.map(({ linkedCustomerActive, ...r }) => ({
      ...r,
      ...(canViewCustomers ? {customerLinkState: linkedCustomerActive === true ? 'linkedActive' : linkedCustomerActive === false ? 'linkedInactive' : 'unlinked'} : {}),
      hasInvoice: r.invoiceId !== null,
      ...(!canViewInvoices && {
        invoiceId: undefined, invoiceNumber: undefined, invoiceStatus: undefined,
        invoiceTotalHalalas: undefined, invoicePaidHalalas: undefined,
        invoiceCreditedHalalas: undefined, paidHalalas: undefined,
      }),
    }));

    return NextResponse.json({
      bookings: presentBookingData(enriched, bookingVisibility(role, permissions)),
      summary: { total:Number(totals.total), revenueHalalas:Number(totals.revenue), ...(canViewInvoices ? {paidHalalas:Number(totals.paid)} : {}), ...(canViewCustomers ? {scope:{linkedActive:{count:Number(totals.linkedActiveCount),valueHalalas:Number(totals.linkedActiveValue)},linkedInactive:{count:Number(totals.linkedInactiveCount),valueHalalas:Number(totals.linkedInactiveValue)},unlinked:{count:Number(totals.unlinkedCount),valueHalalas:Number(totals.unlinkedValue)},cancelled:{count:Number(totals.cancelled),valueHalalas:Number(totals.cancelledValue)}}} : {}), statusCounts:{draft:Number(totals.draft),confirmed:Number(totals.confirmed),completed:Number(totals.completed),cancelled:Number(totals.cancelled)} },
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'bookings_list_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
