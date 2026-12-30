import { NextResponse } from 'next/server';
import { eq, desc, count, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { receiptVouchers } from '@/lib/schema';
import { verifyAuth, ApiAuthError, BusinessError } from '@/lib/api-auth';

import { receiptRefundAvailability } from '@/lib/receipt-refund-availability';
import { readForAgency } from '@/lib/db-context';
import { requireFeature } from '@/lib/feature-access';
import { userHasFeature } from '@/lib/user-permissions';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    const url      = new URL(request.url);
    const page     = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1',  10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset   = (page - 1) * pageSize;

    if (url.searchParams.get('view') === 'register') {
      if (!userHasFeature(role, permissions, 'payments')) {
        throw new ApiAuthError('ليس لديك صلاحية للوصول لهذا القسم', 403);
      }
      const method = url.searchParams.get('method') ?? 'all';
      const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
      const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
      return await readForAgency(agencyId, async tx => {
        await requireFeature(agencyId, 'payments', tx);
        await requireFeature(agencyId, 'receipt_vouchers', tx);
        // A mirrored payment and receipt share both an accounting entry and
        // voucher number. The register keeps the printable receipt document.
        const { rows: [result] } = await tx.execute(sql`
          with documents as (
            select r.id, 'receipt' as kind, r.voucher_number, r.date,
              r.customer_name, r.method, abs(r.amount_halalas) as amount_halalas,
              r.is_refund = 'true' as is_refund, r.booking_id, r.invoice_id, r.created_at,
              exists (select 1 from receipt_vouchers rev where rev.agency_id=r.agency_id and rev.original_voucher_id=r.id) as reversed
            from receipt_vouchers r where r.agency_id = ${agencyId}
            union all
            select p.id, 'payment', p.voucher_number, p.date,
              p.customer_name, p.method, abs(p.amount_halalas),
              p.amount_halalas < 0, p.booking_id, p.invoice_id, p.created_at, false
            from payments p where p.agency_id = ${agencyId}
              and not exists (
                select 1 from receipt_vouchers r where r.agency_id = p.agency_id
                  and r.journal_entry_id = p.journal_entry_id and r.voucher_number = p.voucher_number
              )
          ), matched as (
            select d.id, d.kind, coalesce(d.voucher_number, '—') as "voucherNumber", d.date,
              coalesce(d.customer_name, '—') as "customerName", d.method, d.amount_halalas as "amountHalalas",
              coalesce(d.is_refund, false) as "isRefund", d.booking_id as "bookingId",
              d.invoice_id as "invoiceId", i.invoice_number as "invoiceNumber", d.created_at, d.reversed,
              case when i.id is not null then json_build_object('type', i.type, 'status', i.status, 'paidHalalas', i.paid_halalas,
                'totalHalalas', i.total_halalas, 'creditedHalalas', i.credited_halalas, 'cancelledHalalas', i.cancelled_halalas) else null end as "invoiceSnapshot"
            from documents d
            left join invoices i on i.id = d.invoice_id and i.agency_id = ${agencyId}
            where (${method} = 'all' or d.method = ${method})
              and (${q} = '' or d.customer_name ilike ${pattern} or d.voucher_number ilike ${pattern}
                or i.invoice_number ilike ${pattern})
          ), paged as (
            select * from matched order by date desc, created_at desc, kind, id limit ${pageSize} offset ${offset}
          )
          select (select coalesce(json_agg(paged order by date desc, created_at desc, kind, id), '[]') from paged) as vouchers,
            count(*)::int as count,
            coalesce(sum("amountHalalas") filter (where not "isRefund"), 0) as collected,
            coalesce(sum("amountHalalas") filter (where "isRefund"), 0) as refunded,
            count(*) filter (where kind = 'receipt' and not "isRefund") as standalone
          from matched
        `);
        const total = Number(result?.count ?? 0);
        return NextResponse.json({
          vouchers: ((result?.vouchers ?? []) as (Parameters<typeof receiptRefundAvailability>[0])[]).map(row => {
            const { invoiceSnapshot, ...document } = row;
            return { ...document, refundableHalalas: receiptRefundAvailability(row) };
          }),
          summary: {
            collected: Number(result?.collected ?? 0),
            refunded: Number(result?.refunded ?? 0),
            standalone: Number(result?.standalone ?? 0),
          },
          pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
        });
      });
    }

    const [{ total }] = await db
      .select({ total: count(receiptVouchers.id) })
      .from(receiptVouchers)
      .where(eq(receiptVouchers.agencyId, agencyId));

    const rows = await db
      .select()
      .from(receiptVouchers)
      .where(eq(receiptVouchers.agencyId, agencyId))
      .orderBy(desc(receiptVouchers.createdAt))
      .limit(pageSize)
      .offset(offset);

    return NextResponse.json({
      receipts: rows,
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'receipts_list_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
