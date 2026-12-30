import { refundableCustomerCredit, type InvoicePresentationInput } from './invoice-presentation';

/** Availability for a receipt action; posting still rechecks under existing invoice locks. */
export function receiptRefundAvailability(row: {
  kind: string; isRefund: boolean; amountHalalas: number; bookingId?: string | null;
  invoiceSnapshot?: (InvoicePresentationInput & { cancelledHalalas: number }) | null;
}) {
  if (row.kind !== 'payment' || row.isRefund || !row.invoiceSnapshot) return 0;
  const invoice = row.invoiceSnapshot, credit = refundableCustomerCredit(invoice);
  if (credit > 0) return credit;
  if (row.bookingId && invoice.paidHalalas > 0 && ['issued', 'paid', 'partial', 'overdue'].includes(invoice.status)
      && invoice.cancelledHalalas < invoice.totalHalalas) return Math.max(0, Math.min(invoice.paidHalalas, row.amountHalalas, invoice.totalHalalas - invoice.cancelledHalalas));
  return 0;
}
