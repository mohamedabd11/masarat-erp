import { NextResponse } from 'next/server';
import { eq, and, sql, ne } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { bookings } from '@/lib/schema';
import { ApiAuthError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { validateReportRange } from '@/lib/report-dates';

const netBookingValue = sql<number>`${bookings.costPriceHalalas} + ${bookings.profitHalalas}`;
const vatInBookingValue = sql<number>`${bookings.totalPriceHalalas} - (${netBookingValue})`;

/**
 * Booking Profitability Report (ربحية الحجوزات)
 *
 * Returns booking-level and aggregated margin data.
 * groupBy: 'booking' | 'serviceType' | 'employee' | 'month'
 */
export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request, 'manager');

    const url     = new URL(request.url);
    const currentYear = new Date().getFullYear();
    const from    = url.searchParams.get('from')    ?? `${currentYear}-01-01`;
    const to      = url.searchParams.get('to')      ?? `${currentYear}-12-31`;
    const groupBy = url.searchParams.get('groupBy') ?? 'serviceType'; // booking|serviceType|employee|month
    const limit = Math.min(500, Math.max(1, parseInt(url.searchParams.get('limit') ?? '', 10) || 200));

    const valid = validateReportRange(from, to);
    if (!valid.valid) return NextResponse.json({ error: 'الفترة غير صالحة' }, { status: 400 });
    const dateScope = and(
      eq(bookings.agencyId, agencyId),
      sql`${bookings.createdAt} >= ${from}::timestamp`,
      sql`${bookings.createdAt} < (${to}::date + interval '1 day')`,
    );
    const baseWhere = and(dateScope, ne(bookings.status, 'cancelled'));

    return await readForAgency(agencyId, async tx => {
      const [summary] = await tx.select({
        operationalGrossHalalas: sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) filter (where ${bookings.status} <> 'cancelled'), 0)`,
        operationalVatHalalas: sql<string>`coalesce(sum(${vatInBookingValue}) filter (where ${bookings.status} <> 'cancelled'), 0)`,
        cancelledGrossHalalas: sql<string>`coalesce(sum(${bookings.totalPriceHalalas}) filter (where ${bookings.status} = 'cancelled'), 0)`,
        cancelledVatHalalas: sql<string>`coalesce(sum(${vatInBookingValue}) filter (where ${bookings.status} = 'cancelled'), 0)`,
      }).from(bookings).where(dateScope);
      const priceBasis = {
        operationalGrossHalalas: Number(summary?.operationalGrossHalalas ?? 0),
        operationalVatHalalas: Number(summary?.operationalVatHalalas ?? 0),
        cancelledGrossHalalas: Number(summary?.cancelledGrossHalalas ?? 0),
        cancelledVatHalalas: Number(summary?.cancelledVatHalalas ?? 0),
      };

      if (groupBy === 'serviceType') {
        const rows = await tx
          .select({
            serviceType:       bookings.serviceType,
            bookingCount:      sql<number>`cast(count(*) as int)`,
            totalRevenue:      sql<number>`cast(coalesce(sum(${netBookingValue}), 0) as bigint)`,
            totalCost:         sql<number>`cast(coalesce(sum(${bookings.costPriceHalalas}),  0) as bigint)`,
            totalProfit:       sql<number>`cast(coalesce(sum(${bookings.profitHalalas}),     0) as bigint)`,
            totalPaid:         sql<number>`cast(coalesce(sum(${bookings.paidHalalas}),       0) as bigint)`,
          })
          .from(bookings)
          .where(baseWhere)
          .groupBy(bookings.serviceType)
          .orderBy(sql`sum(${bookings.profitHalalas}) desc`);

        const totals = rows.reduce((acc, r) => ({
          bookingCount: acc.bookingCount + Number(r.bookingCount),
          totalRevenue: acc.totalRevenue + Number(r.totalRevenue),
          totalCost:    acc.totalCost    + Number(r.totalCost),
          totalProfit:  acc.totalProfit  + Number(r.totalProfit),
        }), { bookingCount: 0, totalRevenue: 0, totalCost: 0, totalProfit: 0 });

        return NextResponse.json({
          from, to, groupBy, priceBasis,
          rows: rows.map(r => ({
            ...r, groupKey: r.serviceType,
            bookingCount: Number(r.bookingCount),
            totalRevenue: Number(r.totalRevenue),
            totalCost:    Number(r.totalCost),
            totalProfit:  Number(r.totalProfit),
            totalPaid:    Number(r.totalPaid),
            marginPct:    Number(r.totalRevenue) > 0
              ? Math.round(Number(r.totalProfit) / Number(r.totalRevenue) * 10000) / 100
              : 0,
          })),
          totals: { ...totals, marginPct: totals.totalRevenue > 0 ? Math.round(totals.totalProfit / totals.totalRevenue * 10000) / 100 : 0 },
        });
      }

      if (groupBy === 'employee') {
        const rows = await tx
          .select({
            employeeId:    bookings.createdBy,
            bookingCount:  sql<number>`cast(count(*) as int)`,
            totalRevenue:  sql<number>`cast(coalesce(sum(${netBookingValue}), 0) as bigint)`,
            totalCost:     sql<number>`cast(coalesce(sum(${bookings.costPriceHalalas}),  0) as bigint)`,
            totalProfit:   sql<number>`cast(coalesce(sum(${bookings.profitHalalas}),     0) as bigint)`,
          })
          .from(bookings)
          .where(baseWhere)
          .groupBy(bookings.createdBy)
          .orderBy(sql`sum(${bookings.profitHalalas}) desc`);

        return NextResponse.json({
          from, to, groupBy, priceBasis,
          rows: rows.map(r => ({
            employeeId:   r.employeeId ?? 'unknown', groupKey: r.employeeId ?? 'unknown',
            bookingCount: Number(r.bookingCount),
            totalRevenue: Number(r.totalRevenue),
            totalCost:    Number(r.totalCost),
            totalProfit:  Number(r.totalProfit),
            marginPct:    Number(r.totalRevenue) > 0
              ? Math.round(Number(r.totalProfit) / Number(r.totalRevenue) * 10000) / 100
              : 0,
          })),
        });
      }

      if (groupBy === 'month') {
        const rows = await tx
          .select({
            month:         sql<string>`to_char(${bookings.createdAt}, 'YYYY-MM')`,
            bookingCount:  sql<number>`cast(count(*) as int)`,
            totalRevenue:  sql<number>`cast(coalesce(sum(${netBookingValue}), 0) as bigint)`,
            totalCost:     sql<number>`cast(coalesce(sum(${bookings.costPriceHalalas}),  0) as bigint)`,
            totalProfit:   sql<number>`cast(coalesce(sum(${bookings.profitHalalas}),     0) as bigint)`,
          })
          .from(bookings)
          .where(baseWhere)
          .groupBy(sql`to_char(${bookings.createdAt}, 'YYYY-MM')`)
          .orderBy(sql`to_char(${bookings.createdAt}, 'YYYY-MM')`);

        return NextResponse.json({
          from, to, groupBy, priceBasis,
          rows: rows.map(r => ({
            ...r, groupKey: r.month,
            bookingCount: Number(r.bookingCount),
            totalRevenue: Number(r.totalRevenue),
            totalCost:    Number(r.totalCost),
            totalProfit:  Number(r.totalProfit),
            marginPct:    Number(r.totalRevenue) > 0
              ? Math.round(Number(r.totalProfit) / Number(r.totalRevenue) * 10000) / 100
              : 0,
          })),
        });
      }

      // Default: booking-level detail
      const rows = await tx
        .select({
          id:             bookings.id,
          bookingNumber:  bookings.bookingNumber,
          serviceType:    bookings.serviceType,
          customerNameAr: bookings.customerNameAr,
          status:         bookings.status,
          createdBy:      bookings.createdBy,
          totalRevenue:   netBookingValue,
          totalCost:      bookings.costPriceHalalas,
          totalProfit:    bookings.profitHalalas,
          paidHalalas:    bookings.paidHalalas,
          createdAt:      bookings.createdAt,
        })
        .from(bookings)
        .where(baseWhere)
        .orderBy(sql`${bookings.profitHalalas} desc`)
        .limit(limit);

      return NextResponse.json({
        from, to, groupBy, priceBasis,
        rows: rows.map(r => ({
          ...r, groupKey: r.id, label: r.bookingNumber, bookingCount: 1,
          totalRevenue: Number(r.totalRevenue),
          marginPct: r.totalRevenue > 0
            ? Math.round(r.totalProfit / r.totalRevenue * 10000) / 100
            : 0,
        })),
      });
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'booking_profitability_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
