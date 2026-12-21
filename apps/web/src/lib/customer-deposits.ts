import { and, eq, inArray, isNull, lte, ne, notInArray, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { chartOfAccounts, invoices, journalEntries, journalLines, receiptVouchers } from './schema';
import { GL } from './gl-accounts';

export const refundableCreditAmount = sql`case
  when ${invoices.type} not in ('380','388') or ${invoices.status} in ('draft','pending','cancelled') then 0
  else greatest(0, least(${invoices.paidHalalas}, ${invoices.paidHalalas} + ${invoices.creditedHalalas} - ${invoices.totalHalalas}))
end`;

// A reversal references its original voucher and need not have an invoice ID.
export function unreversedReceipt(agencyId: string) {
  return and(
    isNull(receiptVouchers.originalVoucherId),
    sql`coalesce(${receiptVouchers.isRefund}, 'false') <> 'true'`,
    sql`not exists (select 1 from receipt_vouchers r
      where r.agency_id = ${agencyId} and r.original_voucher_id = ${receiptVouchers.id})`,
  );
}

export async function reconcileDeposits(tx: Tx, agencyId: string, today: string) {
  const [receipts] = await tx.select({ total: sql<string>`sum(${receiptVouchers.amountHalalas})` })
    .from(receiptVouchers).where(and(eq(receiptVouchers.agencyId, agencyId), unreversedReceipt(agencyId), isNull(receiptVouchers.invoiceId),
      lte(receiptVouchers.date, today)));
  const [credits] = await tx.select({
    total: sql<string>`sum(greatest(0, ${invoices.paidHalalas} + ${invoices.creditedHalalas} - ${invoices.totalHalalas}))`,
  }).from(invoices).where(and(
    eq(invoices.agencyId, agencyId), inArray(invoices.type, ['380', '388']),
    notInArray(invoices.status, ['cancelled', 'draft']), lte(invoices.issueDate, today),
  ));
  const code = GL.customerDeposits.code;
  const [posted] = await tx.select({
    total: sql<string>`sum(${journalLines.creditHalalas} - ${journalLines.debitHalalas})`,
  }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.agencyId, agencyId), eq(journalEntries.agencyId, agencyId),
      eq(journalLines.accountCode, code), eq(journalEntries.isPosted, true),
      ne(journalEntries.source, 'closing'), lte(journalEntries.date, today)));
  const [account] = await tx.select({ opening: chartOfAccounts.openingBalanceHalalas })
    .from(chartOfAccounts).where(and(eq(chartOfAccounts.agencyId, agencyId), eq(chartOfAccounts.code, code)));
  const unappliedHalalas = Number(receipts?.total ?? 0);
  const surplusHalalas = Number(credits?.total ?? 0);
  const glBalance = Number(posted?.total ?? 0) + Number(account?.opening ?? 0);
  const difference = glBalance - unappliedHalalas - surplusHalalas;
  return { unappliedHalalas, surplusHalalas, glBalance, difference, reconciled: difference === 0 };
}

export type DepositReconciliation = Awaited<ReturnType<typeof reconcileDeposits>>;

// Older refund documents did not copy the customer ID. Only follow a
// same-agency original when no direct customer has been recorded.
export function customerDocument(agencyId: string, customerId: string) {
  return sql`(${invoices.customerId} = ${customerId} or (
    ${invoices.customerId} is null and ${invoices.type} = '381'
    and ${invoices.originalInvoiceId} in (
      select original.id from invoices original
      where original.agency_id = ${agencyId} and original.customer_id = ${customerId}
    )
  ))`;
}
