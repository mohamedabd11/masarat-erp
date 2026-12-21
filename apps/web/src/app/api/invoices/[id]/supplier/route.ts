import { NextResponse } from 'next/server';
import { and, eq, gt, inArray, notInArray, sql } from 'drizzle-orm';
import { assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP, verifyAuth } from '@/lib/api-auth';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import type { Tx } from '@/lib/db';
import { GL } from '@/lib/gl-accounts';
import { auditLog, bookingLines, invoices, journalEntries, journalLines, suppliers } from '@/lib/schema';
import { supplierCredits } from '@/lib/supplier-control';

const saleTypes = ['380', '388'];
const excluded = ['draft', 'pending', 'cancelled', 'refunded', 'credit_noted'];

async function inspectSupplier(tx: Tx, agencyId: string, invoice: typeof invoices.$inferSelect) {
  const bookingId = invoice.bookingId;
  if (!bookingId || !invoice.journalEntryId || !saleTypes.includes(invoice.type) || excluded.includes(invoice.status)) return null;

  const lines = await tx.select({
    id: bookingLines.id, supplierId: bookingLines.supplierId,
    supplierName: bookingLines.supplierName, cost: bookingLines.totalCostHalalas,
  }).from(bookingLines).where(and(
    eq(bookingLines.agencyId, agencyId), eq(bookingLines.bookingId, bookingId),
    eq(bookingLines.status, 'active'), eq(bookingLines.isLegacy, false), gt(bookingLines.totalCostHalalas, 0),
  ));
  const ids = [...new Set(lines.flatMap(line => line.supplierId ? [line.supplierId] : []))];
  if (ids.length > 0) {
    const linked = await tx.select({ id: suppliers.id, nameAr: suppliers.nameAr, nameEn: suppliers.nameEn })
      .from(suppliers).where(and(eq(suppliers.agencyId, agencyId), inArray(suppliers.id, ids)));
    return { linked, candidate: null };
  }

  const name = lines[0]?.supplierName?.trim();
  if (!name || lines.some(line => line.supplierName?.trim() !== name)) return null;
  const candidates = await tx.select({ id: suppliers.id, nameAr: suppliers.nameAr, nameEn: suppliers.nameEn })
    .from(suppliers).where(and(
      eq(suppliers.agencyId, agencyId), eq(suppliers.isActive, true),
      sql`(trim(${suppliers.nameAr}) = ${name} or trim(${suppliers.nameEn}) = ${name})`,
    )).limit(2);
  if (candidates.length !== 1) return null;

  const sales = await tx.select({ id: invoices.id }).from(invoices).where(and(
    eq(invoices.agencyId, agencyId), eq(invoices.bookingId, bookingId),
    inArray(invoices.type, saleTypes), notInArray(invoices.status, excluded),
  )).limit(2);
  if (sales.length !== 1 || sales[0]?.id !== invoice.id) return null;

  const [posted] = await tx.select({
    amount: sql<string>`coalesce(sum(${journalLines.creditHalalas} - ${journalLines.debitHalalas}), 0)`,
  }).from(journalLines).innerJoin(journalEntries, eq(journalLines.entryId, journalEntries.id))
    .where(and(
      eq(journalEntries.agencyId, agencyId), eq(journalEntries.id, invoice.journalEntryId),
      eq(journalEntries.source, 'invoice'), eq(journalEntries.sourceId, invoice.id), eq(journalEntries.isPosted, true),
      eq(journalLines.agencyId, agencyId), eq(journalLines.accountCode, GL.payableSupplier.code),
    ));
  const amount = lines.reduce((sum, line) => sum + line.cost, 0);
  const [reversal] = await supplierCredits(tx, agencyId, invoice.id);
  if (amount <= 0 || amount !== Number(posted?.amount) || Number(reversal?.reversed ?? 0) !== 0) return null;

  return { linked: [], candidate: { ...candidates[0]!, amount, lineIds: lines.map(line => line.id) } };
}

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    return await readForAgency(agencyId, async tx => {
      const [invoice] = await tx.select().from(invoices).where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId)));
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      return NextResponse.json({ supplier: await inspectSupplier(tx, agencyId, invoice) });
    });
  } catch (error) {
    return handleApiError(error, 'invoice_supplier_read_failed');
  }
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json().catch(() => null) as { supplierId?: string; expectedAmount?: number } | null;
    if (!body?.supplierId || !Number.isSafeInteger(body.expectedAmount)) throw new BusinessError('اختر المورد وأكّد المبلغ');
    return await withAgencyContext(agencyId, async tx => {
      const [invoice] = await tx.select().from(invoices)
        .where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId))).for('update');
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      const result = await inspectSupplier(tx, agencyId, invoice);
      const candidate = result?.candidate;
      if (!candidate || candidate.id !== body.supplierId || candidate.amount !== body.expectedAmount) {
        throw new BusinessError('تغيّر إسناد المورد أو المبلغ. أعد تحميل الفاتورة.', 409);
      }

      const now = new Date();
      const changed = await tx.update(bookingLines).set({ supplierId: candidate.id, updatedAt: now })
        .where(and(eq(bookingLines.agencyId, agencyId), inArray(bookingLines.id, candidate.lineIds),
          eq(bookingLines.status, 'active'), sql`${bookingLines.supplierId} is null`))
        .returning({ id: bookingLines.id });
      if (changed.length !== candidate.lineIds.length) throw new BusinessError('تغيرت بنود الحجز. أعد تحميل الفاتورة.', 409);
      const [supplier] = await tx.update(suppliers)
        .set({ balanceHalalas: sql`${suppliers.balanceHalalas} + ${candidate.amount}`, updatedAt: now })
        .where(and(eq(suppliers.id, candidate.id), eq(suppliers.agencyId, agencyId), eq(suppliers.isActive, true),
          eq(suppliers.nameAr, candidate.nameAr),
          sql`${suppliers.nameEn} is not distinct from ${candidate.nameEn}`))
        .returning({ id: suppliers.id, nameAr: suppliers.nameAr, nameEn: suppliers.nameEn });
      if (!supplier) throw new BusinessError('تغير سجل المورد. أعد تحميل الفاتورة.', 409);
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'invoice', resourceId: invoice.id,
        before: { supplierId: null }, after: { supplierId: supplier.id, amountHalalas: candidate.amount },
        metadata: { operation: 'assign_supplier_payable', invoiceNumber: invoice.invoiceNumber, journalEntryId: invoice.journalEntryId },
      });
      return NextResponse.json({ supplier: { linked: [supplier], candidate: null } });
    });
  } catch (error) {
    return handleApiError(error, 'invoice_supplier_assign_failed');
  }
}
