
import { todayIsoDate } from '@/lib/report-dates';
import { GL } from '@/lib/gl-accounts';
import { reverseSupplierCosts } from '@/lib/supplier-control';
import { NextResponse } from 'next/server';
import { eq, and, ne, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { readForAgency } from '@/lib/db-context';
import { agencies, invoices, bookings, payments, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, ApiAuthError, BusinessError, assertRole, ROLES_MANAGER_UP } from '@/lib/api-auth';
import { logAudit } from '@/lib/audit';
import { assertPeriodOpen } from '@/lib/period-lock';
import { getNextJournalNumber } from '@/lib/invoice-counter';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId } = await verifyAuth(request);
    return await readForAgency(agencyId, async tx => {
      const [invoice] = await tx.select().from(invoices)
        .where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId)));
      if (!invoice) return NextResponse.json({ error: 'الفاتورة غير موجودة' }, { status: 404 });
      const [booking] = invoice.bookingId ? await tx.select({ bookingNumber: bookings.bookingNumber }).from(bookings)
        .where(and(eq(bookings.id, invoice.bookingId), eq(bookings.agencyId, agencyId))) : [];
      const [original] = invoice.originalInvoiceId ? await tx.select({ invoiceNumber: invoices.invoiceNumber }).from(invoices).where(and(eq(invoices.id, invoice.originalInvoiceId), eq(invoices.agencyId, agencyId))) : [];
      const [refunds] = await tx.select({ amount: sql<string>`coalesce(sum(case when ${payments.amountHalalas} < 0 then -${payments.amountHalalas} else 0 end), 0)::text` })
        .from(payments).where(and(eq(payments.agencyId, agencyId), eq(payments.invoiceId, invoice.id)));
      const [agency] = invoice.isEInvoice ? await tx.select({ environment: agencies.zatcaEnvironment })
        .from(agencies).where(eq(agencies.id, agencyId)) : [];
      return NextResponse.json({ invoice: { ...invoice, bookingNumber: booking?.bookingNumber ?? null, originalInvoiceNumber: original?.invoiceNumber ?? null, refundedHalalas: Number(refunds?.amount ?? 0) }, zatcaConfiguredEnvironment: agency?.environment ?? null });
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const body = await request.json() as { action: string; reason?: string };

    if (body.action !== 'cancel') {
      return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 });
    }

    await db.transaction(async (tx) => {
      // Serialize cancellation with linked note creation. A full reversal
      // would otherwise duplicate a credit or leave an active debit orphaned.
      const [invoice] = await tx.select().from(invoices)
        .where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId))).for('update');
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      if (invoice.status === 'cancelled') throw new BusinessError('الفاتورة ملغاة بالفعل', 409);
      if (invoice.type === '381' || invoice.creditedHalalas > 0 || invoice.cancelledHalalas > 0
          || ['refunded', 'credit_noted'].includes(invoice.status)) {
        throw new BusinessError('لا يمكن عكس إشعار دائن أو فاتورة سبق تسويتها بإشعار أو استرداد', 409);
      }
      if (invoice.status === 'paid' || invoice.paidHalalas > 0) {
        throw new BusinessError('لا يمكن إلغاء فاتورة مدفوعة — يرجى إصدار إشعار دائن بدلاً من ذلك', 409);
      }
      const [linked] = await tx.select({ id: invoices.id }).from(invoices).where(and(
        eq(invoices.agencyId, agencyId), eq(invoices.originalInvoiceId, params.id),
        ne(invoices.status, 'cancelled'),
      )).limit(1);
      if (linked) throw new BusinessError('لا يمكن إلغاء فاتورة مرتبطة بإشعار سارٍ', 409);

      const now = new Date();
      const today = todayIsoDate(now);
      await assertPeriodOpen(agencyId, today, tx);

      // Atomically claim the cancellation: only transition a not-yet-cancelled,
      // unpaid invoice. If 0 rows update, a concurrent cancel already won → abort
      // and roll back so we never post duplicate reversal entries.
      const claim = await tx.update(invoices)
        .set({ status: 'cancelled', updatedAt: now } as never)
        .where(and(
          eq(invoices.id, params.id),
          eq(invoices.agencyId, agencyId),
          ne(invoices.status, 'cancelled'),
          eq(invoices.paidHalalas, 0),
        ))
        .returning({ id: invoices.id });
      if (claim.length === 0) {
        throw new BusinessError('الفاتورة ملغاة بالفعل أو لا يمكن إلغاؤها', 409);
      }

      // Reverse ALL posted JEs linked to this invoice (original booking JE +
      // any subsequent recognition JEs for deferred revenue — IAS 18 / IFRS 15).
      // source='invoice_cancel' prevents re-reversal and distinguishes these entries
      // from the original postings in queries (e.g. balance-sheet already excludes 'closing').
      const allInvoiceJEs = await tx.select().from(journalEntries)
        .where(and(
          eq(journalEntries.agencyId, agencyId),
          eq(journalEntries.sourceId, params.id),
          eq(journalEntries.isPosted, true),
          eq(journalEntries.source, 'invoice'),
        ));

      let apReversal = 0;
      for (const je of allInvoiceJEs) {
        const origLines = await tx.select().from(journalLines)
          .where(and(eq(journalLines.entryId, je.id), eq(journalLines.agencyId, agencyId)));
        if (origLines.length === 0) continue;

        for (const line of origLines) {
          if (line.accountCode === GL.payableSupplier.code) apReversal += line.creditHalalas - line.debitHalalas;
        }
        const revJeNumber = await getNextJournalNumber(agencyId, Number(todayIsoDate(now).slice(0, 4)), tx);
        const revJeId = crypto.randomUUID();
        await tx.insert(journalEntries).values({
          id: revJeId,
          agencyId,
          entryNumber: revJeNumber,
          date: today,
          descriptionAr: `عكس: ${je.descriptionAr}${body.reason ? ' — ' + body.reason : ''}`,
          source: 'invoice_cancel',
          sourceId: params.id,
          isPosted: true,
          totalDebitHalalas:  origLines.reduce((s, l) => s + l.creditHalalas, 0),
          totalCreditHalalas: origLines.reduce((s, l) => s + l.debitHalalas,  0),
          createdBy: uid,
        } as never);
        await tx.insert(journalLines).values(
          origLines.map((l, idx) => ({
            id: crypto.randomUUID(), entryId: revJeId, agencyId,
            accountCode: l.accountCode, accountNameAr: l.accountNameAr, accountNameEn: l.accountNameEn,
            debitHalalas:  l.creditHalalas,
            creditHalalas: l.debitHalalas,
            sortOrder: idx + 1,
          }))
        );
      }
      if (invoice.bookingId && ['380', '388'].includes(invoice.type)) {
        await reverseSupplierCosts(tx, agencyId, invoice.bookingId, invoice.id, apReversal, now, 'cancel');
      }
    });

    await logAudit({
      agencyId, userId: uid,
      action: 'cancel',
      resource: 'invoice',
      resourceId: params.id,
      after: { status: 'cancelled', reason: body.reason ?? '' },
    });

    const [updated] = await db.select().from(invoices)
      .where(and(eq(invoices.id, params.id), eq(invoices.agencyId, agencyId)));
    return NextResponse.json({ invoice: updated });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'cancel_invoice_failed', invoiceId: params.id, error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
