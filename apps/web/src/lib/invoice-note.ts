import { and, eq } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import type { Tx } from './db';
import { customers, invoices } from './schema';
import { postOnce } from './post-once';

type NoteResult = { invoiceId: string; invoiceNumber: string };
type NoteRequest = { idempotencyKey?: string; originalInvoiceId?: string; customerId?: string };

export async function postInvoiceNote<T extends NoteResult>(
  agencyId: string,
  operation: 'creditNote' | 'debitNote',
  body: NoteRequest,
  post: (tx: Tx) => Promise<T>,
) {
  if (body.originalInvoiceId != null && (typeof body.originalInvoiceId !== 'string' || !body.originalInvoiceId.trim())) {
    throw new BusinessError('معرّف الفاتورة الأصلية غير صالح', 400);
  }

  return postOnce(agencyId, operation, body, post);
}

export async function lockNoteOriginal(tx: Tx, agencyId: string, body: NoteRequest) {
  if (!body.originalInvoiceId) {
    if (body.customerId != null) {
      const [customer] = await tx.select({ id: customers.id }).from(customers).where(and(
        eq(customers.id, body.customerId), eq(customers.agencyId, agencyId),
      ));
      if (!customer) throw new BusinessError('العميل غير موجود', 404);
    }
    return null;
  }
  const [original] = await tx.select().from(invoices).where(and(
    eq(invoices.id, body.originalInvoiceId), eq(invoices.agencyId, agencyId),
  )).for('update');
  if (!original) throw new BusinessError('الفاتورة الأصلية غير موجودة', 404);
  if (!['380', '388'].includes(original.type) || !['issued', 'partial', 'paid', 'overdue'].includes(original.status)) {
    throw new BusinessError('نوع الفاتورة الأصلية أو حالتها لا يسمح بإصدار إشعار', 422);
  }
  if (body.customerId != null && body.customerId !== original.customerId) {
    throw new BusinessError('عميل الإشعار لا يطابق الفاتورة الأصلية', 422);
  }
  return original;
}
