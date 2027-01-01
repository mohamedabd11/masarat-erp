import { readForAgency } from '@/lib/db-context';
import { getAgingReport } from '@/lib/ar-aging';
import { todayIsoDate } from '@/lib/report-dates';
import { NextResponse } from 'next/server';
import { eq, and, desc, count, inArray, or } from 'drizzle-orm';
import { invoices, payments } from '@/lib/schema';
import { getCollectionSummary } from '@/lib/collection-summary';
import { verifyAuth, ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireFeature } from '@/lib/feature-access';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    return await readForAgency(agencyId, async db => {
      await requireFeature(agencyId, 'payments', db);
      const url        = new URL(request.url);
      const customerId = url.searchParams.get('customerId') ?? undefined;
      const page       = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1);
      const pageSize   = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
      const offset     = (page - 1) * pageSize;

      const conditions = [eq(payments.agencyId, agencyId)];
      if (customerId) {
        const customerInvoiceIds = db
          .select({ id: invoices.id })
          .from(invoices)
          .where(and(eq(invoices.customerId, customerId), eq(invoices.agencyId, agencyId)));
        conditions.push(or(
          eq(payments.customerId, customerId),
          inArray(payments.invoiceId, customerInvoiceIds),
        )!);
      }

      const [{ total }] = await db
        .select({ total: count(payments.id) })
        .from(payments)
        .where(and(...conditions));

      const rows = await db
        .select()
        .from(payments)
        .where(and(...conditions))
        .orderBy(desc(payments.createdAt))
        .limit(pageSize)
        .offset(offset);

      const collection = await getCollectionSummary(db, agencyId, customerId);

      const asOf = todayIsoDate();
      const aging = await getAgingReport(db, agencyId, asOf, customerId ?? null);
      return NextResponse.json({
        payments: rows,
        summary: {
          ...collection,
          outstanding: aging.summary.totalOutstanding,
          aging: aging.summary,
          asOf,
        },
        pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
      });
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    const reference = crypto.randomUUID();
    const cause = (err as { cause?: { code?: unknown }; code?: unknown; name?: unknown });
    const code = cause?.cause?.code ?? cause?.code;
    console.error(JSON.stringify({ event: 'payments_list_failed', reference, code: typeof code === 'string' && /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'UNCLASSIFIED' }));
    return NextResponse.json({ error: 'تعذر تحميل المدفوعات مؤقتًا. أعد المحاولة.', code: 'PAYMENTS_READ_FAILED', reference }, { status: 500 });
  }
}
