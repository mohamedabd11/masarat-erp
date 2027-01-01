import { and, eq, inArray, sql } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import { collect, lockReceivable, reverseInvoiceAllocation } from './collection';
import type { Tx } from './db';
import { reverseFunds } from './treasury';
import { getNextReceiptNumber } from './invoice-counter';
import { bookings, customers, invoices, journalEntries, receiptVouchers, supplierPayments, suppliers, type Cheque } from './schema';

// The first receipt keeps the original ID. Additional receipts share its posted
// journal entry, one per invoice, and are reversed only through the parent cheque.
export const chequeVoucherId = (id: string) => 'cq-' + id;
type Part = { invoiceId: string; amountHalalas: number };

export function incomingParts(invoiceId: unknown, allocations: unknown, amount: number): Part[] {
  const rows = allocations === undefined ? [{ invoiceId, amountHalalas: amount }] : allocations;
  const invalid = new BusinessError('وزّع كامل المبلغ على فواتير مختلفة بقيم موجبة بالهللات', 422);
  if ((allocations !== undefined && invoiceId != null) || !Array.isArray(rows) || !rows.length || rows.length > 50) {
    throw invalid;
  }
  const seen = new Set<string>();
  let sum = 0;
  const parts: Part[] = [];
  for (const row of rows) {
    if (!row || typeof row.invoiceId !== 'string' || !row.invoiceId.trim() || seen.has(row.invoiceId) ||
        !Number.isSafeInteger(row.amountHalalas) || row.amountHalalas <= 0) throw invalid;
    seen.add(row.invoiceId);
    sum += row.amountHalalas;
    parts.push({ invoiceId: row.invoiceId, amountHalalas: row.amountHalalas });
  }
  if (!Number.isSafeInteger(sum) || sum !== amount) throw invalid;
  return parts;
}

// Acquire all invoice locks before touching bookings, using the same order for returns.
async function lockInvoices(tx: Tx, agencyId: string, ids: string[]) {
  const rows = await tx.select({ id: invoices.id }).from(invoices)
    .where(and(eq(invoices.agencyId, agencyId), inArray(invoices.id, ids))).orderBy(invoices.id).for('update');
  if (rows.length !== ids.length) throw new BusinessError('الفاتورة غير موجودة', 404);
}

export async function applyIncoming(tx: Tx, agencyId: string, parts: Part[], customerId: string | null, date: string) {
  await lockInvoices(tx, agencyId, parts.map(p => p.invoiceId));
  if (customerId === null && parts.length !== 1) throw new BusinessError('يُخصّص الشيك لفاتورة واحدة عند غياب سجل العميل', 422);
  const [customer] = customerId ? await tx.select({ name: customers.nameAr }).from(customers)
    .where(and(eq(customers.agencyId, agencyId), eq(customers.id, customerId))) : [];
  if (customerId && !customer) throw new BusinessError('العميل غير موجود', 404);
  const receipts = [];
  for (const part of parts) {
    const invoice = await lockReceivable(tx, agencyId, part.invoiceId);
    if (invoice.customerId !== customerId || invoice.issueDate > date) {
      throw new BusinessError('تحقق من عميل الفاتورة وتاريخها', 422);
    }
    await collect(tx, invoice, part.amountHalalas, new Date());
    receipts.push({ ...part, customerId, customerName: customer?.name ?? invoice.buyerNameAr ?? invoice.buyerNameEn ?? invoice.invoiceNumber, bookingId: invoice.bookingId });
  }
  return receipts;
}

type Voucher = { voucherNumbers: string[]; agencyId: string; id: string; createdBy: string; journalEntryId: string;
  date: string; amountHalalas: number; method: 'check' };

export async function createChequeVoucher(tx: Tx, input: Voucher, number: string,
  incoming: Awaited<ReturnType<typeof applyIncoming>> | null, supplierId?: string, supplierAdvance = false) {
  const { voucherNumbers, ...common } = input;
  const { agencyId, amountHalalas } = common;
  if (incoming) {
    await tx.insert(receiptVouchers).values(incoming.map((receipt, index) => ({
      ...common, ...receipt, id: index ? common.id + ':' + index : common.id,
      voucherNumber: voucherNumbers[index]!, description: 'شيك ' + number,
    })));
    return incoming[0]!.customerName;
  }
  const voucherNumber = voucherNumbers[0]!;
  if (!supplierId) throw new BusinessError('حدد المورد', 422);
  // A supplier advance is a debit balance in the existing AP control account.
  // Keep the same signed balance in the supplier ledger so future costs and reversals reconcile.
  const [supplier] = await tx.update(suppliers).set({
    balanceHalalas: sql`${suppliers.balanceHalalas} - ${amountHalalas}`, updatedAt: new Date(),
  }).where(and(eq(suppliers.agencyId, agencyId), eq(suppliers.id, supplierId), eq(suppliers.isActive, true),
    supplierAdvance ? sql`${suppliers.balanceHalalas} <= 0` : sql`${suppliers.balanceHalalas} >= ${amountHalalas}`)).returning({ name: suppliers.nameAr });
  if (!supplier) throw new BusinessError('تحقق من المستحقات. يستخدم الدفع المقدم لمورد نشط دون رصيد مستحق.', 422);
  await tx.insert(supplierPayments).values({
    ...common, voucherNumber, supplierId, supplierName: supplier.name, payeeName: supplier.name,
    expenseCategory: 'supplier', reference: number,
  });
  return supplier.name;
}

export async function reverseChequeVoucher(tx: Tx, cheque: Cheque, journalEntryId: string, date: string, uid: string) {
  const { agencyId, amountHalalas } = cheque;
  const id = chequeVoucherId(cheque.id);
  const common = { agencyId, date, amountHalalas, journalEntryId, createdBy: uid,
    id: crypto.randomUUID(), isRefund: 'true', method: 'check' };
  const conflict = new BusinessError('تعذر مطابقة الشيك مع السند المرتبط به', 409);
  if (cheque.type === 'incoming') {
    const [first] = await tx.select().from(receiptVouchers)
      .where(and(eq(receiptVouchers.id, id), eq(receiptVouchers.agencyId, agencyId)));
    if (!first?.journalEntryId) throw conflict;
    const [posted] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(
      eq(journalEntries.id, first.journalEntryId), eq(journalEntries.agencyId, agencyId),
      eq(journalEntries.source, 'cheque'), eq(journalEntries.sourceId, cheque.id), eq(journalEntries.isPosted, true),
      eq(journalEntries.totalDebitHalalas, amountHalalas), eq(journalEntries.totalCreditHalalas, amountHalalas)));
    if (!posted) throw conflict;
    const originals = await tx.select().from(receiptVouchers).where(and(eq(receiptVouchers.agencyId, agencyId),
      eq(receiptVouchers.journalEntryId, posted.id))).orderBy(receiptVouchers.invoiceId).for('update');
    if (!originals.length || (!first.customerId && originals.length !== 1) || originals.some(r => !r.invoiceId || r.customerId !== first.customerId ||
        (r.id !== id && !r.id.startsWith(id + ':')) || r.method !== 'check' || r.originalVoucherId ||
        r.isRefund === 'true' || !Number.isSafeInteger(r.amountHalalas) || r.amountHalalas <= 0) ||
        originals.reduce((sum, r) => sum + r.amountHalalas, 0) !== amountHalalas) throw conflict;
    await lockInvoices(tx, agencyId, originals.map(r => r.invoiceId!));
    const now = new Date();
    const lines = [];
    for (const orig of originals) {
      const [invoice] = await tx.select({ customerId: invoices.customerId, bookingId: invoices.bookingId })
        .from(invoices).where(and(eq(invoices.id, orig.invoiceId!), eq(invoices.agencyId, agencyId)));
      if (invoice?.customerId !== orig.customerId || invoice?.bookingId !== orig.bookingId) throw conflict;
      lines.push(...await reverseInvoiceAllocation(tx, agencyId, orig, now));
      if (orig.bookingId) {
        const [booking] = await tx.update(bookings).set({
          paidHalalas: sql`${bookings.paidHalalas} - ${orig.amountHalalas}`, updatedAt: now,
        }).where(and(eq(bookings.id, orig.bookingId), eq(bookings.agencyId, agencyId),
          sql`${bookings.paidHalalas} >= ${orig.amountHalalas}`)).returning({ id: bookings.id });
        if (!booking) throw conflict;
      }
    }
    // Keep the same lock order as collection: invoices, bank, counters.
    if (cheque.status === 'cleared') {
      if (!cheque.bankAccountId) throw conflict;
      await reverseFunds(tx, agencyId, 'cheque', cheque.id, journalEntryId, date, amountHalalas, cheque.bankAccountId);
    }
    for (const orig of originals) {
      const voucherNumber = await getNextReceiptNumber(agencyId, Number(date.slice(0,4)), tx);
      await tx.insert(receiptVouchers).values({ ...common, id: crypto.randomUUID(), amountHalalas: orig.amountHalalas,
        voucherNumber, originalVoucherId: orig.id, customerName: orig.customerName,
        description: 'عكس شيك ' + cheque.chequeNumber });
    }
    return lines;
  }
  const [orig] = await tx.update(supplierPayments).set({ status: 'reversed' }).where(and(
    eq(supplierPayments.id, id), eq(supplierPayments.agencyId, agencyId), eq(supplierPayments.method, 'check'),
    eq(supplierPayments.amountHalalas, amountHalalas), eq(supplierPayments.status, 'completed'))).returning();
  if (!orig?.supplierId || !orig.voucherNumber || orig.isRefund === 'true') throw conflict;
  await tx.insert(supplierPayments).values({ ...common, voucherNumber: orig.voucherNumber + '-REV',
    originalPaymentId: id, supplierId: orig.supplierId, supplierName: orig.supplierName,
    payeeName: orig.payeeName, expenseCategory: 'supplier', reference: cheque.chequeNumber });
  const [restored] = await tx.update(suppliers).set({
    balanceHalalas: sql`${suppliers.balanceHalalas} + ${amountHalalas}`, updatedAt: new Date(),
  }).where(and(eq(suppliers.id, orig.supplierId), eq(suppliers.agencyId, agencyId))).returning({ id: suppliers.id });
  if (!restored) throw conflict;
  return null;
}
