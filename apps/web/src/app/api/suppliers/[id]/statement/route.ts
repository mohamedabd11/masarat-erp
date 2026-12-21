import { ApiAuthError } from '@/lib/api-auth';
import { userHasFeature } from '@/lib/user-permissions';
import { NextResponse } from 'next/server';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { verifyAuth, handleApiError } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { GL } from '@/lib/gl-accounts';
import { bookingLines, invoices, journalEntries, journalLines, supplierPayments, suppliers } from '@/lib/schema';
import { remainingCosts, supplierCredits, type Cost } from '@/lib/supplier-control';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    if (!userHasFeature(role, permissions, 'accounting')) {
      throw new ApiAuthError('ليس لديك صلاحية للوصول لهذا القسم', 403);
    }
    const id = params.id;
    return await readForAgency(agencyId, async tx => {
      const [supplier] = await tx.select({
        nameAr: suppliers.nameAr, nameEn: suppliers.nameEn, balanceHalalas: suppliers.balanceHalalas,
      }).from(suppliers).where(and(eq(suppliers.id, id), eq(suppliers.agencyId, agencyId)));
      if (!supplier) return NextResponse.json({ error: 'المورد غير موجود' }, { status: 404 });

      // Preserve other suppliers' shares when applying the original invoice's credit notes.
      const credits = supplierCredits(tx, agencyId).as('credits');
      const relatedBookings = tx.select({ bookingId: bookingLines.bookingId }).from(bookingLines).where(and(
        eq(bookingLines.agencyId, agencyId), eq(bookingLines.supplierId, id),
      ));
      const costs = await tx.select({
        id: invoices.id, number: invoices.invoiceNumber, date: invoices.issueDate,
        base: invoices.supplierReversalBaseHalalas, reversed: credits.reversed,
        supplierId: bookingLines.supplierId, amount: sql<string>`sum(${bookingLines.totalCostHalalas})`,
      }).from(invoices)
        .innerJoin(bookingLines, and(eq(bookingLines.bookingId, invoices.bookingId), eq(bookingLines.agencyId, agencyId)))
        .leftJoin(credits, eq(credits.invoiceId, invoices.id))
        .where(and(eq(invoices.agencyId, agencyId), inArray(invoices.type, ['380', '388']),
          notInArray(invoices.status, ['draft', 'cancelled']), inArray(invoices.bookingId, relatedBookings),
          eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false), sql`${bookingLines.totalCostHalalas} > 0`,
        )).groupBy(invoices.id, credits.reversed, bookingLines.supplierId);

      const sales = new Map<string, { number: string; date: string; base: number | null; reversed: number; costs: Cost[] }>();
      for (const row of costs) {
        const sale = sales.get(row.id) ?? { number: row.number, date: row.date, base: row.base, reversed: Number(row.reversed ?? 0), costs: [] };
        sale.costs.push({ supplierId: row.supplierId, totalCostHalalas: Number(row.amount) });
        sales.set(row.id, sale);
      }
      const documents = [...sales.entries()].map(([invoiceId, sale]) => {
        const cost = sale.costs.find(line => line.supplierId === id)?.totalCostHalalas ?? 0;
        const net = remainingCosts(sale.costs, sale.reversed, sale.base).get(id) ?? 0;
        return { id: invoiceId, type: 'invoice', number: sale.number, date: sale.date, creditHalalas: cost, debitHalalas: cost - net };
      }).filter(document => document.creditHalalas !== 0);

      // Voucher lines carry the exact AP portion, including foreign currency and reversals.
      const payments = await tx.select({
        id: supplierPayments.id, number: supplierPayments.voucherNumber, date: journalEntries.date,
        debit: sql<string>`sum(${journalLines.debitHalalas})`, credit: sql<string>`sum(${journalLines.creditHalalas})`,
      }).from(supplierPayments)
        .innerJoin(journalEntries, and(eq(journalEntries.id, supplierPayments.journalEntryId),
          eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true)))
        .innerJoin(journalLines, and(eq(journalLines.entryId, journalEntries.id), eq(journalLines.agencyId, agencyId),
          eq(journalLines.accountCode, GL.payableSupplier.code)))
        .where(and(eq(supplierPayments.agencyId, agencyId), eq(supplierPayments.supplierId, id)))
        .groupBy(supplierPayments.id, journalEntries.date);
      const rows = [...documents, ...payments.map(row => ({
        id: row.id, number: row.number, type: 'payment', date: row.date, debitHalalas: Number(row.debit), creditHalalas: Number(row.credit),
      }))].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
      const documentedHalalas = rows.reduce((total, row) => total + row.creditHalalas - row.debitHalalas, 0);
      return NextResponse.json({ supplier, rows, documentedHalalas, differenceHalalas: supplier.balanceHalalas - documentedHalalas });
    });
  } catch (err) {
    return handleApiError(err, 'supplier_statement_failed');
  }
}
