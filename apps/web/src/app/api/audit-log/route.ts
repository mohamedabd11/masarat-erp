import { alias } from 'drizzle-orm/pg-core';
import { NextResponse } from 'next/server';
import { eq, and, desc, gte, lt, count, ilike, or, inArray, sql } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { ACTION_AR, RESOURCE_AR } from '@/lib/audit-presentation';
import { auditLog, users, invoices, bookings, journalEntries, receiptVouchers, supplierPayments, payments, quotes } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { isStrictIsoDate } from '@/lib/report-dates';

const originalInvoice = alias(invoices, 'audit_original_invoice');

export async function GET(request: Request) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const url      = new URL(request.url);
    const resource = url.searchParams.get('resource') ?? undefined;
    const userId   = url.searchParams.get('userId')   ?? undefined;
    const from     = url.searchParams.get('from')     ?? undefined;
    const to       = url.searchParams.get('to')       ?? undefined;
    const q        = url.searchParams.get('q')?.trim().slice(0, 100);
    const pageSize = Math.min(500, Math.max(1, parseInt(url.searchParams.get('limit') ?? '100', 10) || 100));
    const page     = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
    const offset   = (page - 1) * pageSize;

    const conditions = [eq(auditLog.agencyId, agencyId)];
    if ((from && !isStrictIsoDate(from)) || (to && !isStrictIsoDate(to)) || (from && to && from > to)) {
      return NextResponse.json({ error: 'الفترة غير صالحة' }, { status: 400 });
    }
    if (resource) conditions.push(resource === 'receipt_voucher' ? inArray(auditLog.resource, ['receipt_voucher', 'payment']) : eq(auditLog.resource, resource));
    if (userId)   conditions.push(eq(auditLog.userId, userId));
    if (from)     conditions.push(gte(auditLog.createdAt, new Date(`${from}T00:00:00+03:00`)));
    if (to)       conditions.push(lt(auditLog.createdAt, new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 86_400_000)));
    const documentNumber = sql<string | null>`coalesce(
      ${invoices.invoiceNumber}, ${bookings.bookingNumber}, ${journalEntries.entryNumber},
      ${receiptVouchers.voucherNumber}, ${supplierPayments.voucherNumber}, ${payments.voucherNumber}, ${quotes.quoteNumber},
      ${auditLog.metadata}->>'voucherNumber', ${auditLog.metadata}->>'invoiceNumber',
      ${auditLog.after}->>'entryNumber', ${auditLog.after}->>'bookingNumber',
      ${auditLog.after}->>'invoiceNumber', ${auditLog.after}->>'voucherNumber', ${auditLog.after}->>'documentNumber'
    )`;
    if (q) {
      const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      const actions = Object.entries(ACTION_AR).filter(([, label]) => label.includes(q)).map(([key]) => key);
      const resources = Object.entries(RESOURCE_AR).filter(([, label]) => label.includes(q)).map(([key]) => key);
      conditions.push(or(
        ilike(users.nameAr, pattern), ilike(users.nameEn, pattern), ilike(users.email, pattern),
        ilike(auditLog.userEmail, pattern), ilike(auditLog.action, pattern), ilike(auditLog.resource, pattern),
        ilike(documentNumber, pattern), ilike(originalInvoice.invoiceNumber, pattern),
        ...['invoiceNumber', 'originalInvoiceNumber', 'voucherNumber', 'reference'].flatMap(key => [
          ilike(sql`${auditLog.metadata}->>${key}`, pattern), ilike(sql`${auditLog.after}->>${key}`, pattern),
        ]),
        ilike(sql`${auditLog.after}->>'nameAr'`, pattern),
        ilike(sql`${auditLog.before}->>'nameAr'`, pattern),
        actions.length ? inArray(auditLog.action, actions) : undefined,
        resources.length ? inArray(auditLog.resource, resources) : undefined,
      )!);
    }

    const { rows, total } = await readForAgency(agencyId, async tx => {
      const joined = () => tx.select({
        entry: auditLog, nameAr: users.nameAr, nameEn: users.nameEn, email: users.email,
        documentNumber: documentNumber.as('document_number'),
        originalInvoiceNumber: originalInvoice.invoiceNumber,
      }).from(auditLog)
        .leftJoin(users, and(eq(users.id, auditLog.userId), eq(users.agencyId, agencyId)))
        .leftJoin(invoices, and(eq(invoices.id, auditLog.resourceId), eq(invoices.agencyId, agencyId),
          inArray(auditLog.resource, ['invoice', 'credit_note', 'debit_note'])))
        .leftJoin(originalInvoice, and(eq(originalInvoice.id, invoices.originalInvoiceId), eq(originalInvoice.agencyId, agencyId)))
        .leftJoin(bookings, and(eq(bookings.id, auditLog.resourceId), eq(bookings.agencyId, agencyId), eq(auditLog.resource, 'booking')))
        .leftJoin(journalEntries, and(eq(journalEntries.id, auditLog.resourceId), eq(journalEntries.agencyId, agencyId), eq(auditLog.resource, 'journal_entry')))
        .leftJoin(receiptVouchers, and(eq(receiptVouchers.id, auditLog.resourceId), eq(receiptVouchers.agencyId, agencyId), eq(auditLog.resource, 'receipt_voucher')))
        .leftJoin(supplierPayments, and(eq(supplierPayments.id, auditLog.resourceId), eq(supplierPayments.agencyId, agencyId), eq(auditLog.resource, 'supplier_payment')))
        .leftJoin(payments, and(eq(payments.id, auditLog.resourceId), eq(payments.agencyId, agencyId), eq(auditLog.resource, 'payment')))
        .leftJoin(quotes, and(eq(quotes.id, auditLog.resourceId), eq(quotes.agencyId, agencyId), eq(auditLog.resource, 'quote')))
        .where(and(...conditions));
      const [{ total }] = await tx.select({ total: count() }).from(joined().as('filtered'));
      const rows = await joined().orderBy(desc(auditLog.createdAt), desc(auditLog.id)).limit(pageSize).offset(offset);
      return { rows, total };
    });

    return NextResponse.json({
      auditLog: rows.map(({ entry, nameAr, nameEn, email, documentNumber, originalInvoiceNumber }) => ({
        ...entry, documentNumber,
        after: originalInvoiceNumber && ['credit_note','debit_note'].includes(entry.resource) ? { ...(entry.after && typeof entry.after === 'object' && !Array.isArray(entry.after) ? entry.after : {}), originalInvoiceNumber } : entry.after,
        actorNameAr: nameAr, actorNameEn: nameEn, userEmail: entry.userEmail ?? email,
      })),
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
