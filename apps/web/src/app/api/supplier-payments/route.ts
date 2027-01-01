import { NextResponse } from 'next/server';
import { eq, and, desc, count, sql } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { postedSupplierPayment, signedSupplierPaymentHalalas } from '@/lib/supplier-payment-balances';
import { supplierPayments } from '@/lib/schema';
import { verifyAuth, ApiAuthError } from '@/lib/api-auth';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    const url = new URL(request.url);
    const bookingId = url.searchParams.get('bookingId') ?? undefined;
    const page     = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset   = (page - 1) * pageSize;

    const conditions = [eq(supplierPayments.agencyId, agencyId)];
    if (bookingId) conditions.push(eq(supplierPayments.bookingId, bookingId));

    const where = and(...conditions);
    const { total, netPaidHalalas, rows } = await readForAgency(agencyId, async tx => {
      const [summary] = await tx.select({
        total: count(supplierPayments.id),
        netPaidHalalas: sql<number>`coalesce(sum(${signedSupplierPaymentHalalas}) filter (where ${postedSupplierPayment}), 0)`.mapWith(Number),
      }).from(supplierPayments).where(where);
      const rows = await tx.select().from(supplierPayments).where(where)
        .orderBy(desc(supplierPayments.createdAt), desc(supplierPayments.id))
        .limit(pageSize).offset(offset);
      return { ...summary, rows };
    });

    return NextResponse.json({
      payments: rows,
      ...(bookingId ? { netPaidHalalas } : {}),
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
