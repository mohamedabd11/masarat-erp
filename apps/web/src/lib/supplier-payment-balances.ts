import { and, eq, inArray, sql } from 'drizzle-orm';
import { GL } from './gl-accounts';
import type { Tx } from './db';
import { bookingLines, journalLines, supplierPayments } from './schema';

export const postedSupplierPayment = inArray(supplierPayments.status, ['completed', 'reversed', 'reversal']);
export const signedSupplierPaymentHalalas = sql`case
  when ${supplierPayments.isRefund} = 'true' or ${supplierPayments.originalPaymentId} is not null
    or ${supplierPayments.status} = 'reversal'
  then -abs(${supplierPayments.amountHalalas}) else abs(${supplierPayments.amountHalalas}) end`;

export async function bookingSupplierRemaining(tx: Tx, agencyId: string, bookingId: string, supplierId: string) {
  const [cost] = await tx.select({ total: sql<number>`coalesce(sum(${bookingLines.totalCostHalalas}), 0)` })
    .from(bookingLines).where(and(
      eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, bookingId),
      eq(bookingLines.supplierId, supplierId), eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false),
    ));
  const [paid] = await tx.select({ total: sql<number>`coalesce(sum(coalesce(
    (select sum(${journalLines.debitHalalas} - ${journalLines.creditHalalas}) from ${journalLines}
     where ${journalLines.agencyId} = ${agencyId} and ${journalLines.entryId} = ${supplierPayments.journalEntryId}
       and ${journalLines.accountCode} = ${GL.payableSupplier.code}), ${signedSupplierPaymentHalalas})), 0)` })
    .from(supplierPayments).where(and(
      eq(supplierPayments.agencyId, agencyId), eq(supplierPayments.bookingId, bookingId),
      eq(supplierPayments.supplierId, supplierId), eq(supplierPayments.expenseCategory, 'supplier'),
      postedSupplierPayment,
    ));
  return Math.max(0, Number(cost?.total ?? 0) - Number(paid?.total ?? 0));
}
