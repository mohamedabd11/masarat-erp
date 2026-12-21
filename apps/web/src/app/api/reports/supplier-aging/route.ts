/**
 * GET /api/reports/supplier-aging?asOf=YYYY-MM-DD
 *
 * Supplier Accounts Payable Aging Report.
 * Ages positive supplier subledger balances using invoice dates and reconciles
 * them to net posted trade AP, with supplier recoverables shown separately.
 *
 * Buckets: Current (0-30d), 31-60d, 61-90d, 90+d
 */
import { NextResponse } from 'next/server';
import { eq, and, lte, inArray, notInArray, sql } from 'drizzle-orm';
import { remainingCosts, supplierCredits, type Cost } from '@/lib/supplier-control';
import type { Tx } from '@/lib/db';
import { readForAgency } from '@/lib/db-context';
import { suppliers, bookingLines, invoices, journalLines, journalEntries, chartOfAccounts, supplierPayments } from '@/lib/schema';
import { ApiAuthError } from '@/lib/api-auth';
import { GL } from '@/lib/gl-accounts';
import { exactAmount } from '@/lib/statement-ledger';
import { requireReportAccess } from '@/lib/report-access';
import { allocateSupplierBalanceByAge, type SupplierObligation } from '@/lib/supplier-aging';
import { isStrictIsoDate, todayIsoDate } from '@/lib/report-dates';
import { VOUCHER_RECLASSIFICATION } from '@/lib/voucher-reclassification';

const emptyTotals = { current: 0, days31_60: 0, days61_90: 0, days91plus: 0, unallocated: 0, total: 0 };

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

  // Use the same posted, as-of basis as the trial balance. Only identify GL-only
  // vouchers when the journal has a durable link to a voucher without a supplier.
  const apCode = GL.payableSupplier.code;
  const netCredit = sql`${journalLines.creditHalalas} - ${journalLines.debitHalalas}`;
  const unlinkedVoucher = sql`exists (select 1 from ${supplierPayments}
    where ${supplierPayments.agencyId} = ${agencyId}
      and ${supplierPayments.id} = ${journalEntries.sourceId}
      and ${supplierPayments.supplierId} is null
      and ((${journalEntries.source} = 'payment' and ${supplierPayments.journalEntryId} = ${journalEntries.id})
        or ${journalEntries.source} = ${VOUCHER_RECLASSIFICATION}))`;
  const [apGl] = await db
    .select({
      netCredit: sql<string>`coalesce(sum(${netCredit}), 0)`,
      unlinkedVoucherNet: sql<string>`coalesce(sum(${netCredit}) filter (where ${unlinkedVoucher}), 0)`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(
      eq(journalLines.agencyId, agencyId),
      eq(journalEntries.agencyId, agencyId),
      eq(journalEntries.isPosted, true),
      eq(journalLines.accountCode, apCode),
      lte(journalEntries.date, asOf),
    ));
  const [openingRow] = await db
    .select({ opening: chartOfAccounts.openingBalanceHalalas, type: chartOfAccounts.type })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.agencyId, agencyId), eq(chartOfAccounts.code, apCode)));
  const opening = exactAmount(openingRow?.opening ?? 0);
  const debitNormal = openingRow?.type === 'asset' || openingRow?.type === 'expense';
  const apGlBalance = exactAmount(exactAmount(apGl?.netCredit ?? 0) + (debitNormal ? -opening : opening));

  const supBalRows = await db
    .select({
      total: sql<string>`coalesce(sum(${suppliers.balanceHalalas}), 0)`,
      recoverable: sql<string>`coalesce(sum(greatest(-${suppliers.balanceHalalas}, 0)), 0)`,
    })
    .from(suppliers)
    .where(eq(suppliers.agencyId, agencyId));
  const supplierBalanceTotal = exactAmount(supBalRows[0]?.total ?? 0);
  const recoverableHalalas = exactAmount(supBalRows[0]?.recoverable ?? 0);
  const unlinkedVoucherNetHalalas = exactAmount(apGl?.unlinkedVoucherNet ?? 0);
  const difference = historicalSnapshotAvailable ? exactAmount(apGlBalance - supplierBalanceTotal) : null;

  const reconciliation = {
    supplierBalanceTotal,
    apGlBalance,
    recoverableHalalas,
    grossPayablesHalalas: exactAmount(supplierBalanceTotal + recoverableHalalas),
    unlinkedVoucherNetHalalas,
    unassignedInvoiceCostHalalas: 0,
    unassignedCostDocuments: [] as { invoiceId: string; number: string; amountHalalas: number }[],
    unexplainedDifference: difference === null ? null : exactAmount(difference - unlinkedVoucherNetHalalas),
    difference,
    reconciled: difference === 0,
    balanceSnapshotDate,
    historicalSnapshotAvailable,
  };

  if (!historicalSnapshotAvailable) {
    return NextResponse.json({ asOf, rows: [], totals: emptyTotals, reconciliation });
  }

  // Inactive suppliers may still have a payable. Never hide a real liability
  // merely because the supplier master record was deactivated.
  const allSuppliers = await db
    .select()
    .from(suppliers)
    .where(and(
      eq(suppliers.agencyId, agencyId),
      sql`${suppliers.balanceHalalas} > 0`,
    ));

  // Compute the remaining amount of each sale before allocating FIFO.
  const credits = supplierCredits(db, agencyId, undefined, asOf).as('credits');
  const lots = await db.select({
    id: invoices.id, number: invoices.invoiceNumber, date: invoices.issueDate, reversed: credits.reversed,
    postedCost: sql<string>`(select coalesce(sum(l.credit_halalas - l.debit_halalas), 0)
      from journal_lines l join journal_entries e on e.id = l.entry_id and e.agency_id = l.agency_id
      where l.agency_id = ${agencyId} and l.account_code = ${apCode}
        and e.id = ${invoices.journalEntryId} and e.is_posted and e.date <= ${asOf})`,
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
  const sales = new Map<string, { number: string; date: string; reversed: number; base: number | null; postedCost: number; costs: Cost[] }>();
  for (const lot of lots) {
    const sale = sales.get(lot.id) ?? { number: lot.number, date: lot.date, base: lot.base,
      postedCost: exactAmount(lot.postedCost), reversed: Number(lot.reversed ?? 0), costs: [] as Cost[] };
    sale.costs.push({ supplierId: lot.supplierId, totalCostHalalas: Number(lot.totalCostHalalas) });
    sales.set(lot.id, sale);
  }
  const obligationMap = new Map<string, SupplierObligation[]>();
  for (const [invoiceId, sale] of sales) {
    const sourceCost = sale.costs.reduce((sum, cost) => sum + cost.totalCostHalalas, 0);
    for (const [id, amountHalalas] of remainingCosts(sale.costs, sale.reversed, sale.base, true)) {
      if (id === '') {
        // Explain only a durable posted invoice whose AP matches its cost lots.
        // Unknown legacy/mismatched allocations remain an unexplained difference.
        if (amountHalalas > 0 && sale.postedCost === sourceCost && sale.reversed >= 0 && sale.reversed <= sourceCost) {
          reconciliation.unassignedCostDocuments.push({ invoiceId, number: sale.number, amountHalalas });
          reconciliation.unassignedInvoiceCostHalalas += amountHalalas;
        }
        continue;
      }
      const existing = obligationMap.get(id) ?? [];
      existing.push({ date: sale.date, amountHalalas });
      obligationMap.set(id, existing);
    }
  }
  reconciliation.unassignedCostDocuments.sort((a, b) => a.number.localeCompare(b.number));
  reconciliation.unexplainedDifference = exactAmount(difference! - unlinkedVoucherNetHalalas - reconciliation.unassignedInvoiceCostHalalas);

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
    emptyTotals,
  );

  return NextResponse.json({ asOf, rows, totals, reconciliation });
}
