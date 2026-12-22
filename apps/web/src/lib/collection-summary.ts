import { sql } from 'drizzle-orm';
import type { Tx } from './db';

/** Count each cash movement once, retaining the invoice allocation of reversals. */
export async function getCollectionSummary(tx: Tx, agencyId: string, customerId?: string, invoiceStatus?: string) {
  const { rows: [row] } = await tx.execute(sql`
    with movements as (
      select p.invoice_id, p.customer_id, p.amount_halalas as amount
      from payments p where p.agency_id = ${agencyId}
      union all
      select coalesce(r.invoice_id, original.invoice_id), coalesce(r.customer_id, original.customer_id),
        case when r.is_refund = 'true' then -abs(r.amount_halalas) else abs(r.amount_halalas) end
      from receipt_vouchers r
      left join receipt_vouchers original on original.id = r.original_voucher_id and original.agency_id = ${agencyId}
      where r.agency_id = ${agencyId} and not exists (
        select 1 from payments p where p.agency_id = ${agencyId}
          and p.voucher_number = r.voucher_number and p.journal_entry_id = r.journal_entry_id
      )
    ), scoped as (
      select m.*, i.id as allocated_invoice from movements m
      left join invoices i on i.id = m.invoice_id and i.agency_id = ${agencyId}
      where (${customerId ?? null}::text is null or m.customer_id = ${customerId ?? null} or i.customer_id = ${customerId ?? null})
        and (${invoiceStatus ?? null}::text is null or i.status = ${invoiceStatus ?? null})
    )
    select coalesce(sum(amount), 0) as net,
      coalesce(sum(amount) filter (where allocated_invoice is not null), 0) as invoiced,
      coalesce(sum(amount) filter (where allocated_invoice is null), 0) as unallocated
    from scoped
  `);
  return { netCollected: Number(row?.net ?? 0), invoiceCollected: Number(row?.invoiced ?? 0), unallocatedCollected: Number(row?.unallocated ?? 0) };
}
