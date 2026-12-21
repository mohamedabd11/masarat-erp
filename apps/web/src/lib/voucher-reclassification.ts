import { and, eq } from 'drizzle-orm';
import type { Tx } from '@/lib/db';
import { GL } from '@/lib/gl-accounts';
import { journalEntries, type SupplierPayment } from '@/lib/schema';

export const VOUCHER_RECLASSIFICATION = 'voucher_reclassification';

export function canReclassifyExpense(payment: SupplierPayment, lines: {
  accountCode: string; debitHalalas: number; creditHalalas: number;
}[]) {
  return payment.expenseCategory === 'supplier' && payment.status === 'completed'
    && !payment.bookingId && !payment.supplierId && !payment.originalPaymentId && payment.isRefund !== 'true'
    && Number.isSafeInteger(payment.amountHalalas) && payment.amountHalalas > 0 && lines.length === 2
    && lines.some(line => line.accountCode === GL.payableSupplier.code && line.debitHalalas === payment.amountHalalas && !line.creditHalalas)
    && lines.some(line => line.accountCode === (payment.method === 'cash' ? GL.cash.code : GL.bank.code)
      && line.creditHalalas === payment.amountHalalas && !line.debitHalalas)
    && ['cash', 'bank_transfer'].includes(payment.method);
}

export async function findVoucherReclassification(tx: Pick<Tx, 'select'>, agencyId: string, voucherId: string) {
  const [entry] = await tx.select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber, date: journalEntries.date })
    .from(journalEntries).where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.source, VOUCHER_RECLASSIFICATION),
      eq(journalEntries.sourceId, voucherId), eq(journalEntries.isPosted, true)));
  return entry ?? null;
}
