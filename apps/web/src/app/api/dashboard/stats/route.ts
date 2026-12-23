import { NextResponse } from 'next/server';
import { eq, and, gte, lt, sql, isNotNull } from 'drizzle-orm';
import {
  invoices, bookings,
} from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { userHasFeature } from '@/lib/user-permissions';
import { billingRevenueBridge, getProfitAndLoss } from '@/lib/profit-and-loss';
import { readForAgency } from '@/lib/db-context';
import { todayIsoDate } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    if (!userHasFeature(role, permissions, 'reports') || !userHasFeature(role, permissions, 'invoices')) {
      throw new ApiAuthError('ليس لديك صلاحية للوصول لهذا القسم', 403);
    }

    const [y, month] = todayIsoDate().split('-').map(Number) as [number, number];
    const m = month - 1;

    const startOfMonth = new Date(Date.UTC(y, m, 1) - 3 * 3_600_000);
    const startOfNext  = new Date(Date.UTC(y, m + 1, 1) - 3 * 3_600_000);

    // ISO date strings for journal_entries.date (TEXT 'YYYY-MM-DD')
    const startMonthStr = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    const endMonthStr   = m === 11
      ? `${y + 1}-01-01`
      : `${y}-${String(m + 2).padStart(2, '0')}-01`;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);

    return await readForAgency(agencyId, async tx => {
      // ── Gross bookings: total invoiced to customers this month ────────────────
      // This is NOT the agency's revenue — it includes the ticket/service cost
      // that is a pass-through to the supplier (agent model, IFRS 15).
      const [invoiceAgg] = await tx
        .select({
          grossBookings: sql<number>`coalesce(sum(case
            when ${invoices.type} = '381' then -${invoices.subtotalHalalas}
            else ${invoices.subtotalHalalas}
          end), 0)`,
          vat: sql<number>`coalesce(sum(case
            when ${invoices.type} = '381' then -${invoices.vatHalalas}
            else ${invoices.vatHalalas}
          end), 0)`,
        })
        .from(invoices)
        .where(and(
          eq(invoices.agencyId, agencyId),
          gte(invoices.issueDate, startMonthStr),
          lt(invoices.issueDate, endMonthStr),
          sql`${invoices.status} not in ('cancelled', 'draft')`,
        ));

      const monthGrossBookings = Number(invoiceAgg?.grossBookings ?? 0);
      const monthVat           = Number(invoiceAgg?.vat           ?? 0);

      const profit = await getProfitAndLoss(tx, agencyId, { from: startMonthStr, to: lastDay });
      const monthRevenue = profit.totalRevenue;

      // ── Management margin (not an IFRS P&L figure) ────────────────────────────
      // Gross bookings − ticket cost = agency operating margin.
      // Useful for tracking business volume and supplier cost efficiency.
      const monthBookingRows = await tx
        .select({
          costPriceHalalas: bookings.costPriceHalalas,
          status:           bookings.status,
        })
        .from(bookings)
        .innerJoin(invoices, and(
          eq(invoices.bookingId, bookings.id),
          eq(invoices.agencyId,  agencyId),
          sql`${invoices.status} NOT IN ('cancelled','refunded')`,
          sql`${invoices.type} IN ('380','388')`,
        ))
        .where(and(
          eq(bookings.agencyId,  agencyId),
          gte(bookings.createdAt, startOfMonth),
          lt(bookings.createdAt,  startOfNext),
          sql`${bookings.status} NOT IN ('cancelled')`,
          isNotNull(invoices.bookingId),
        ));

      let monthCost = 0;
      for (const bk of monthBookingRows) monthCost += bk.costPriceHalalas;
      const monthProfit = monthGrossBookings - monthCost;

      // ── AR outstanding ────────────────────────────────────────────────────────
      const arRows = await tx
        .select({ total: invoices.totalHalalas, paid: invoices.paidHalalas, credited: invoices.creditedHalalas })
        .from(invoices)
        .where(and(
          eq(invoices.agencyId, agencyId),
          sql`${invoices.type} <> '381'`,
          sql`${invoices.status} IN ('issued','partial','overdue')`,
        ));

      const arOutstanding = arRows.reduce((s, r) => s + Math.max(0, r.total - r.paid - r.credited), 0);

      // ── Active / pending bookings this month ──────────────────────────────────
      const bkRows = await tx
        .select({ status: bookings.status })
        .from(bookings)
        .where(and(
          eq(bookings.agencyId,  agencyId),
          gte(bookings.createdAt, startOfMonth),
          lt(bookings.createdAt,  startOfNext),
        ));

      let activeBookings  = 0;
      let pendingBookings = 0;
      for (const bk of bkRows) {
        if (bk.status === 'confirmed') activeBookings++;
        if (bk.status === 'draft')     pendingBookings++;
      }

      return NextResponse.json({
        stats: {
          monthRevenue,        // IFRS 15 agent commission (e.g. 700) — matches P&L
          revenueBridge: billingRevenueBridge(monthGrossBookings, profit),
          monthGrossBookings,  // total customer billing (e.g. 6,700) — management KPI
          monthVat,
          monthCost,
          monthProfit,
          activeBookings,
          pendingBookings,
          arOutstanding,
        },
      });
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
