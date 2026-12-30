import { isCreditNote, signedInvoiceTotal } from '@/lib/invoice-presentation';
export interface CustomerStatementEntry { id: string; date: Date; createdAt?: string; type: 'invoice' | 'payment' | 'refund' | 'adjustment'; descAr: string; descEn: string; reference: string; debitH: number; creditH: number }
export interface CustomerStatementSource {
 statement?: { openingBalanceHalalas: number };
 recentInvoices?: { id: string; invoiceNumber: string; totalHalalas: number; paidHalalas: number; type: string; status: string; issueDate: string | null; createdAt: string }[];
 recentPayments?: { id: string; amountHalalas: number; method: string; voucherNumber: string | null; date: string; createdAt: string; unapplied?: boolean }[];
 recentReceipts?: { id: string; amountHalalas: number; method: string; voucherNumber: string | null; date: string; createdAt: string; unapplied?: boolean }[];
 openingEntries?: { id: string; date: string; entryNumber: string; reference: string | null; source: string; debitHalalas: number; creditHalalas: number }[];
}
const METHOD_AR: Record<string, string> = { cash: 'نقداً', bank_transfer: 'تحويل بنكي', card: 'بطاقة ائتمان', online: 'دفع إلكتروني' };
export function customerStatementEntries(source: CustomerStatementSource): CustomerStatementEntry[] {
        const invoiceList = source.recentInvoices ?? [];
        const paymentList = [
          ...(source.recentPayments ?? []).map(row => ({ ...row, key: `pay-${row.id}` })),
          ...(source.recentReceipts ?? []).map(row => ({ ...row, key: `receipt-${row.id}` })),
        ];

        // 3. Build statement entries
        const statement: CustomerStatementEntry[] = [];

        for(const entry of source.openingEntries??[]){
          const reverse=entry.source==='customer_opening_reversal';
          statement.push({id:entry.id,date:new Date(entry.date),type:'adjustment',reference:entry.entryNumber,
            descAr:reverse?'عكس رصيد افتتاحي':'رصيد افتتاحي مرحّل',descEn:reverse?'Opening reversal':'Posted opening balance',debitH:entry.debitHalalas,creditH:entry.creditHalalas});
        }
        if (!source.openingEntries?.length && source.statement?.openingBalanceHalalas) {
          statement.push({
            id: 'opening', date: new Date(0), type: 'adjustment', reference: '—',
            descAr: 'رصيد افتتاحي سابق غير مرحّل بهذا المسار', descEn: 'Legacy opening balance without a posting in this workflow',
            debitH: source.statement.openingBalanceHalalas, creditH: 0,
          });
        }

        for (const inv of invoiceList) {
          if (inv.status === 'cancelled' || inv.status === 'draft') continue;
          const issueDate = inv.issueDate
            ? new Date(inv.issueDate)
            : new Date(inv.createdAt);
          const invNumber = inv.invoiceNumber ?? inv.id;

          const creditNote = isCreditNote(inv);
          const signedTotal = signedInvoiceTotal(inv);
          statement.push({
            id:        `inv-${inv.id}`,
            date:      issueDate,
            createdAt: inv.createdAt,
            type:      creditNote ? 'adjustment' : 'invoice',
            descAr:    creditNote ? `إشعار دائن — ${invNumber}` : `فاتورة — ${invNumber}`,
            descEn:    creditNote ? `Credit Note — ${invNumber}` : `Invoice — ${invNumber}`,
            reference: invNumber,
            debitH:    creditNote ? 0 : Math.max(0, signedTotal),
            creditH:   creditNote ? Math.abs(signedTotal) : 0,
          });
        }

        for (const pay of paymentList) {
          const amount       = pay.amountHalalas ?? 0;
          const amountAbs    = Math.abs(amount);
          const receivedAt   = pay.date ? new Date(pay.date) : new Date(pay.createdAt);
          const method        = pay.method ?? 'cash';
          const methodAr      = METHOD_AR[method] ?? 'دفعة';
          const receiptNumber = pay.voucherNumber ?? pay.id;
          const isRefund      = amount < 0;

          statement.push({
            id:       pay.key,
            date:     receivedAt,
            createdAt: pay.createdAt,
            type:     isRefund ? 'refund' : 'payment',
            descAr:   isRefund
              ? `استرداد — ${receiptNumber}`
              : `${pay.unapplied ? 'سند قبض غير مخصص' : 'دفعة'} — ${methodAr} — ${receiptNumber}`,
            descEn:   isRefund
              ? `Refund — ${receiptNumber}`
              : `${pay.unapplied ? 'Unapplied receipt' : 'Payment'} — ${method} — ${receiptNumber}`,
            reference: receiptNumber,
            debitH:   isRefund ? amountAbs : 0,
            creditH:  isRefund ? 0 : amountAbs,
          });
        }

return statement;
}
