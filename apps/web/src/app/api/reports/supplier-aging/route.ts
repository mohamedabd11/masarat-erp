/**
 * GET /api/reports/supplier-aging?asOf=YYYY-MM-DD
 *
 * Supplier Accounts Payable Aging Report.
 * Uses suppliers.balance_halalas (positive = agency owes supplier) and assigns
 * the open balance to invoice obligations by FIFO settlement. Payment dates are
 * not obligation dates and must never be used as the age basis.
 *
 * Buckets: Current (0-30d), 31-60d, 61-90d, 90+d
 */
import { NextResponse } from 'next/server';
import { eq, and, ne, lte, inArray, notInArray, sql } from 'drizzle-orm';
import { remainingCosts, supplierCredits, type Cost } from '@/lib/supplier-control';
import type { Tx } from '@/lib/db';
import { readForAgency } from '@/lib/db-context';
import { suppliers, bookingLines, invoices, journalLines, journalEntries, chartOfAccounts } from '@/lib/schema';
import { ApiAuthError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { allocateSupplierBalanceByAge, type SupplierObligation } from '@/lib/supplier-aging';
import { isStrictIsoDate, todayIsoDate } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const url   = new URL(request.url);
    const asOf  = url.searchParams.get('asOf') ?? todayIsoDate();
    if (!isStrictIsoDate(asOf)) {
      return NextResponse.json({ error: 'asOf يجب أن يكون تاريخاً صحيحاً بصيغة YYYY-MM-DD' }, { status: 400 });
    }
    return await readForAgency(agencyId, tx => supplierReport(tx, agencyId, asOf));
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'supplier_aging_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

async function supplierReport(db: Tx, agencyId: string, asOf: string) {
  const balanceSnapshotDate = todayIsoDate();
  const historicalSnapshotAvailable = asOf === balanceSnapshotDate;

  // ── Reconcile the subledger to the GL control account (2000) ──────────────
  // suppliers.balanceHalalas is maintained at invoice time (CRIT-9) and on
  // payment, but in-house/legacy lines with no supplierId book to 2000 without a
  // supplier attribution. Surface the difference between Σ subledger balances and
  // the GL AP balance so it can never silently diverge.
  const apGlRows = await db
    .select({ netCredit: sql<number>`cast(coalesce(sum(${journalLines.creditHalalas} - ${journalLines.debitHalalas}), 0) as bigint)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(
      eq(journalLines.agencyId, agencyId),
      eq(journalEntries.agencyId, agencyId),
      eq(journalEntries.isPosted, true),
      ne(journalEntries.source, 'closing'),
      sql`${journalLines.accountCode} = '2000'`,
      lte(sql`${journalEntries.date}`, sql`${asOf}`),
    ));
  const [openingRow] = await db
    .select({ opening: chartOfAccounts.openingBalanceHalalas })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.agencyId, agencyId), eq(chartOfAccounts.code, '2000')));
  const apGlBalance = Number(apGlRows[0]?.netCredit ?? 0) + Number(openingRow?.opening ?? 0);

  const supBalRows = await db
    .select({
      total: sql<string>`coalesce(sum(${suppliers.balanceHalalas}), 0)`,
      recoverable: sql<string>`coalesce(sum(greatest(-${suppliers.balanceHalalas}, 0)), 0)`,
    })
    .from(suppliers)
    .where(eq(suppliers.agencyId, agencyId));
  const supplierBalanceTotal = Number(supBalRows[0]?.total ?? 0);

  const reconciliation = {
    supplierBalanceTotal,
    apGlBalance,
    recoverableHalalas: Number(supBalRows[0]?.recoverable ?? 0),
    difference: historicalSnapshotAvailable ? apGlBalance - supplierBalanceTotal : null,
    reconciled: historicalSnapshotAvailable && apGlBalance === supplierBalanceTotal,
    balanceSnapshotDate,
    historicalSnapshotAvailable,
  };

  // Inactive suppliers may still have a payable. Never hide a real liability
  // merely because the supplier master record was deactivated.
  const allSuppliers = await db
    .select()
    .from(suppliers)
    .where(and(
      eq(suppliers.agencyId, agencyId),
      sql`${suppliers.balanceHalalas} > 0`,
    ));

  if (allSuppliers.length === 0) {
    return NextResponse.json({ asOf, rows: [], totals: { current: 0, days31_60: 0, days61_90: 0, days91plus: 0, unallocated: 0, total: 0 }, reconciliation });
  }

  // Compute the remaining amount of each sale before allocating FIFO.
  const credits = supplierCredits(db, agencyId).as('credits');
  const lots = await db.select({
    id: invoices.id, date: invoices.issueDate, reversed: credits.reversed,
    base: invoices.supplierReversalBaseHalalas,
    supplierId: bookingLines.supplierId,
    totalCostHalalas: sql<string>`sum(${bookingLines.totalCostHalalas})`,
  }).from(invoices)
    .innerJoin(bookingLines, and(eq(bookingLines.bookingId, invoices.bookingId), eq(bookingLines.agencyId, agencyId)))
    .leftJoin(credits, eq(credits.invoiceId, invoices.id))
    .where(and(
      eq(invoices.agencyId, agencyId), inArray(invoices.type, ['380', '388']),
      notInArray(invoices.status, ['draft', 'cancelled', 'refunded', 'credit_noted']),
      eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false),
      lte(invoices.issueDate, asOf), sql`${bookingLines.totalCostHalalas} > 0`,
    )).groupBy(invoices.id, invoices.issueDate, credits.reversed, bookingLines.supplierId);
  const sales = new Map<string, { date: string; reversed: number; base: number | null; costs: Cost[] }>();
  for (const lot of lots) {
    const sale = sales.get(lot.id) ?? { date: lot.date, base: lot.base, reversed: Number(lot.reversed ?? 0), costs: [] as Cost[] };
    sale.costs.push({ supplierId: lot.supplierId, totalCostHalalas: Number(lot.totalCostHalalas) });
    sales.set(lot.id, sale);
  }
  const obligationMap = new Map<string, SupplierObligation[]>();
  for (const sale of sales.values()) {
    for (const [id, amountHalalas] of remainingCosts(sale.costs, sale.reversed, sale.base)) {
      const existing = obligationMap.get(id) ?? [];
      existing.push({ date: sale.date, amountHalalas });
      obligationMap.set(id, existing);
    }
  }

  const rows = allSuppliers.map(s => {
    const buckets = allocateSupplierBalanceByAge(
      s.balanceHalalas,
      obligationMap.get(s.id) ?? [],
      asOf,
    );

    return {
      supplierId:   s.id,
      supplierName: s.nameAr,
      supplierType: s.type ?? '',
      ...buckets,
      total: buckets.total,
    };
  }).filter(r => r.total > 0);

  const totals = rows.reduce(
    (acc, r) => ({
      current:    acc.current    + r.current,
      days31_60:  acc.days31_60  + r.days31_60,
      days61_90:  acc.days61_90  + r.days61_90,
      days91plus: acc.days91plus + r.days91plus,
      unallocated: acc.unallocated + r.unallocated,
      total:      acc.total      + r.total,
    }),
    { current: 0, days31_60: 0, days61_90: 0, days91plus: 0, unallocated: 0, total: 0 },
  );

  return NextResponse.json({ asOf, rows, totals, reconciliation });
}
