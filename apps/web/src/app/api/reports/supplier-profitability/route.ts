import { NextResponse } from 'next/server';
import { eq, and, sql, ne } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { bookings, supplierPayments } from '@/lib/schema';
import { ApiAuthError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';

/**
 * Supplier Profitability Report (ربحية الموردين)
 *
 * Groups revenue, cost, and profit by supplier based on:
 * - supplierPayments (cost paid to supplier)
 * - bookings linked to supplier via supplierPayments.bookingId
 */
export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request, 'manager');

    const url  = new URL(request.url);
    const currentYear = new Date().getFullYear();
    const from = url.searchParams.get('from') ?? `${currentYear}-01-01`;
    const to   = url.searchParams.get('to')   ?? `${currentYear}-12-31`;

    const { costRows, revenueRows } = await readForAgency(agencyId, async tx => {
      // ── Cost per supplier (from supplier payments) ────────────────────────────
      const costRows = await tx
        .select({
          supplierId:   supplierPayments.supplierId,
          supplierName: supplierPayments.supplierName,
          paymentCount: sql<number>`count(*) FILTER (WHERE ${supplierPayments.isRefund} IS DISTINCT FROM 'true' AND ${supplierPayments.status}='completed')::int`,
          totalCost:    sql<number>`cast(coalesce(sum(CASE WHEN ${supplierPayments.isRefund}='true' THEN -abs(${supplierPayments.amountHalalas}) ELSE abs(${supplierPayments.amountHalalas}) END), 0) as int)`,
        })
        .from(supplierPayments)
        .where(and(
          eq(supplierPayments.agencyId, agencyId),
          sql`${supplierPayments.status} IN ('completed','reversed')`,
          sql`${supplierPayments.date} >= ${from}`,
          sql`${supplierPayments.date} <= ${to}`,
        ))
        .groupBy(supplierPayments.supplierId, supplierPayments.supplierName)
        .orderBy(sql`sum(CASE WHEN ${supplierPayments.isRefund}='true' THEN -abs(${supplierPayments.amountHalalas}) ELSE abs(${supplierPayments.amountHalalas}) END) desc`);

      // ── Revenue per supplier (via bookings linked through supplier payments) ──
      // Deduplicate by booking identity per supplier. Two bookings can have the
      // same price, and one booking can have several payments.
      const linked = tx.selectDistinct({
        supplierId: supplierPayments.supplierId,
        bookingId: bookings.id,
        price: bookings.totalPriceHalalas,
      })
        .from(supplierPayments)
        .innerJoin(bookings, and(
          eq(bookings.id, supplierPayments.bookingId),
          eq(bookings.agencyId, agencyId),
          ne(bookings.status, 'cancelled'),
        ))
        .where(and(
          eq(supplierPayments.agencyId, agencyId),
          sql`${supplierPayments.status} IN ('completed','reversed')`,
          sql`${supplierPayments.date} >= ${from}`,
          sql`${supplierPayments.date} <= ${to}`,
        ))
        .as('linked_bookings');
      const revenueRows = await tx.select({
        supplierId: linked.supplierId,
        totalRevenue: sql<string>`coalesce(sum(${linked.price}), 0)`,
        bookingCount: sql<number>`count(*)::int`,
      }).from(linked).groupBy(linked.supplierId);

      return { costRows, revenueRows };
    });

    const revenueMap = new Map<string, { revenue: number; bookingCount: number }>();
    for (const r of revenueRows) {
      revenueMap.set(r.supplierId ?? '', {
        revenue:      Number(r.totalRevenue),
        bookingCount: Number(r.bookingCount),
      });
    }

    const rows = costRows.map(r => {
      const sid     = r.supplierId ?? '';
      const rev     = revenueMap.get(sid);
      const revenue = rev?.revenue ?? 0;
      const cost    = Number(r.totalCost);
      const profit  = revenue - cost;

      return {
        supplierId:    sid || null,
        supplierName:  r.supplierName ?? 'غير محدد',
        paymentCount:  Number(r.paymentCount),
        bookingCount:  rev?.bookingCount ?? 0,
        totalRevenue:  revenue,
        totalCost:     cost,
        totalProfit:   profit,
        marginPct:     revenue > 0 ? Math.round(profit / revenue * 10000) / 100 : 0,
      };
    });

    const totals = rows.reduce((acc, r) => ({
      totalRevenue: acc.totalRevenue + r.totalRevenue,
      totalCost:    acc.totalCost    + r.totalCost,
      totalProfit:  acc.totalProfit  + r.totalProfit,
    }), { totalRevenue: 0, totalCost: 0, totalProfit: 0 });

    return NextResponse.json({ from, to, rows, totals, basis:'net_supplier_payments' });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'supplier_profitability_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
