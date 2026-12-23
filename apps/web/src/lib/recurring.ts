import { todayIsoDate } from '@/lib/report-dates';
/**
 * Recurring invoice scheduling + generation.
 *
 * `calcNextIssueDate` is the single source of truth for advancing a schedule
 * (shared by the create route and the generator).
 *
 * `generateDueRecurringInvoices` issues an invoice for every active schedule whose
 * nextIssueAt has arrived. It mirrors the journal-entry logic of
 * POST /api/invoices/create-direct (Dr 1120 / Cr 4100 / Cr 2200) so generated
 * invoices are indistinguishable from manually-created direct invoices.
 *
 * Concurrency: each schedule is advanced with a conditional UPDATE that matches the
 * exact nextIssueAt we read. Two concurrent runs cannot both issue for the same
 * period — the loser matches 0 rows and the whole transaction rolls back, so no
 * duplicate invoice and no skipped period.
 */
import { eq, and, lte, gte, or, isNull, sql } from 'drizzle-orm';
import { db } from './db';
import { BusinessError } from './api-auth';
import { checkCustomerCredit } from './customer-credit';
import { auditLog, recurringInvoices, invoices, journalEntries, journalLines, agencies } from './schema';
import { getNextInvoiceNumber, getNextJournalNumber } from './invoice-counter';
import { assertPeriodOpen } from './period-lock';
import { buildZatcaInvoiceRecord, parseStoredInvoiceItems, submitInvoiceToZatca } from './zatca-einvoice';

const AC = {
  receivable: { code: '1120', ar: 'ذمم مدينة - عملاء',           en: 'Accounts Receivable' },
  revenue:    { code: '4100', ar: 'إيراد خدمات السفر',            en: 'Revenue - Travel Services' },
  vatPayable: { code: '2200', ar: 'ضريبة القيمة المضافة مستحقة', en: 'VAT Payable' },
};

/**
 * Advance a schedule date by one period. All arithmetic is in UTC and clamps the
 * target day to the last day of the target month, so a month-end schedule never
 * skips a month (e.g. monthly from 2026-01-31 → 2026-02-28, not 2026-03-31).
 */
export function calcNextIssueDate(frequency: string, dayOfMonth: number, from: Date): string {
  const y = from.getUTCFullYear();
  const m = from.getUTCMonth();      // 0-indexed
  const d = from.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (yy: number, mm0: number, dd: number) => `${yy}-${pad(mm0 + 1)}-${pad(dd)}`;

  if (frequency === 'weekly') {
    const nd = new Date(Date.UTC(y, m, d) + 7 * 24 * 60 * 60 * 1000);
    return fmt(nd.getUTCFullYear(), nd.getUTCMonth(), nd.getUTCDate());
  }

  const addMonths = (n: number): string => {
    const total   = m + n;
    const yy      = y + Math.floor(total / 12);
    const mm      = ((total % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
    return fmt(yy, mm, Math.min(dayOfMonth || d, lastDay));
  };

  if (frequency === 'monthly')   return addMonths(1);
  if (frequency === 'quarterly') return addMonths(3);
  if (frequency === 'yearly') {
    const lastDay = new Date(Date.UTC(y + 1, m + 1, 0)).getUTCDate();
    return fmt(y + 1, m, Math.min(d, lastDay));
  }
  return fmt(y, m, d); // unknown frequency — no advance (defensive)
}

export interface RecurringRunResult {
  generated: number;
  skipped:   number;
  errors:    number;
  invoiceIds: string[];
}

export async function generateDueRecurringInvoices(now: Date = new Date(), agencyId?: string): Promise<RecurringRunResult> {
  const today = todayIsoDate(now);

  // Active schedules due today (or overdue), not past their end date.
  const due = await db
    .select()
    .from(recurringInvoices)
    .where(and(
      agencyId ? eq(recurringInvoices.agencyId, agencyId) : undefined,
      eq(recurringInvoices.isActive, true),
      lte(recurringInvoices.nextIssueAt, today),
      or(isNull(recurringInvoices.endDate), gte(recurringInvoices.endDate, today)),
    ))
    .limit(200);

  const out: RecurringRunResult = { generated: 0, skipped: 0, errors: 0, invoiceIds: [] };
  if (due.length === 0) return out;

  for (const r of due) {
    // Misconfigured zero-amount template — nothing to invoice. Skip without
    // advancing so the owner can notice and fix it.
    if ((r.totalHalalas ?? 0) <= 0) { out.skipped++; continue; }

    try {
      const issued = await issueRecurringInvoice(r, now);
      const newInvoiceId = issued?.invoiceId;
      if (newInvoiceId) {
        out.generated++;
        out.invoiceIds.push(newInvoiceId);
        // Phase 2 submission — gated on production onboarding, never throws.
        await submitInvoiceToZatca(r.agencyId, newInvoiceId);
      }
      else out.skipped++;
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ event: 'recurring_invoice_generation_failed', recurringId: r.id, error: String(err) }));
    }
  }

  return out;
}

export function recurringTotal(subtotal: number, vat: number, total = subtotal + vat) {
  if (![subtotal, vat, total].every(Number.isSafeInteger) || subtotal <= 0 || vat < 0 || total !== subtotal + vat) {
    throw new BusinessError('إجمالي الفاتورة الدورية يجب أن يساوي المبلغ قبل الضريبة مضافًا إليه الضريبة', 422);
  }
  return total;
}

// A manual run consumes the same due occurrence as the scheduler. Submission
// to external services remains a separate scheduler-only step.
export async function issueRecurringInvoice(r: typeof recurringInvoices.$inferSelect, now: Date, userId?: string) {
  const today = todayIsoDate(now);
  if (!r.isActive || r.nextIssueAt > today || (r.endDate && r.endDate < today)) return null;
  recurringTotal(r.subtotalHalalas, r.vatHalalas, r.totalHalalas);
  return db.transaction(async tx => {
    // ── Race-safe claim: advance the schedule only if nextIssueAt is still
    // exactly what we read. 0 rows → another run already issued this period.
    const dayOfMonth = r.dayOfMonth ?? new Date(r.startDate).getDate();
    const nextAfter  = calcNextIssueDate(r.frequency, dayOfMonth, new Date(r.nextIssueAt));
    if (nextAfter <= r.nextIssueAt) throw new BusinessError('تعذر تقديم تاريخ الاستحقاق', 422);
    const [claimed]  = await tx
      .update(recurringInvoices)
      .set({
        nextIssueAt:  nextAfter,
        lastIssuedAt: today,
        totalIssued:  sql`${recurringInvoices.totalIssued} + 1`,
        updatedAt:    now,
      })
      .where(and(
        eq(recurringInvoices.id, r.id),
        eq(recurringInvoices.agencyId, r.agencyId),
        or(isNull(recurringInvoices.endDate), gte(recurringInvoices.endDate, today)),
        eq(recurringInvoices.nextIssueAt, r.nextIssueAt),
        eq(recurringInvoices.isActive, true),
      ))
      .returning({ id: recurringInvoices.id });
    if (!claimed) return null; // already claimed by a concurrent run

    const [agency] = await tx.select().from(agencies).where(eq(agencies.id, r.agencyId));
    if (!agency) throw new BusinessError('الوكالة غير موجودة', 404);

    await assertPeriodOpen(r.agencyId, today, tx);

    const isVatRegistered = agency.isVatRegistered ?? false;
    const subtotalHalalas = r.subtotalHalalas;
    const vatHalalas      = r.vatHalalas;
    const totalHalalas    = r.totalHalalas;
    const year            = now.getFullYear();

    const customer = r.customerId != null
      ? await checkCustomerCredit(tx, r.agencyId, r.customerId, totalHalalas) : null;
    const buyerVatNumber = customer?.vatNumber ?? null;
    const invoiceNumber = await getNextInvoiceNumber(
      r.agencyId, isVatRegistered ? 'taxInvoice' : 'commercialInvoice', year, tx,
    );
    const jeNumber = await getNextJournalNumber(r.agencyId, year, tx);
    const invId    = crypto.randomUUID();
    const jeId     = crypto.randomUUID();
    const buyer    = r.buyerNameAr ?? r.title;

    // Keep the existing QR fallback after validating the financial totals.
    let zatcaRecord: ReturnType<typeof buildZatcaInvoiceRecord> | null = null;
    if (isVatRegistered && agency.vatNumber) {
      try {
        zatcaRecord = buildZatcaInvoiceRecord({
          uuid:            crypto.randomUUID(),
          invoiceNumber,
          issueDateTime:   now,
          sellerNameAr:    agency.nameAr,
          sellerNameEn:    agency.nameEn,
          vatNumber:       agency.vatNumber,
          crNumber:        agency.crNumber,
          buyerName:       buyer,
          buyerVatNumber,
          vatRatePercent:  agency.vatRate ?? 15,
          subtotalHalalas,
          vatHalalas,
          totalHalalas,
          items:           parseStoredInvoiceItems(r.items),
        });
      } catch (zErr) {
        console.error(JSON.stringify({ event: 'recurring_zatca_record_failed', recurringId: r.id, error: String(zErr) }));
      }
    }

    await tx.insert(invoices).values({
      id:              invId,
      agencyId:        r.agencyId,
      invoiceNumber,
      type:            '388',
      customerId:      r.customerId ?? null,
      sellerNameAr:    agency.nameAr,
      sellerNameEn:    agency.nameEn ?? null,
      sellerVatNumber: agency.vatNumber ?? null,
      sellerCrNumber:  agency.crNumber  ?? null,
      sellerAddress:   agency.addressAr ?? null,
      buyerNameAr:     buyer,
      buyerVatNumber,
      subtotalHalalas,
      vatHalalas,
      totalHalalas,
      paidHalalas:     0,
      issueDate:       today,
      status:          'issued',
      isEInvoice:      isVatRegistered,
      items:           (r.items ?? null) as never,
      notes:           r.notes ?? `فاتورة دورية: ${r.title}`,
      paymentMethod:   r.paymentMethod ?? null,
      journalEntryId:  jeId,
      createdBy:       userId ?? r.createdBy ?? 'system',
      zatcaUuid:       zatcaRecord?.uuid ?? crypto.randomUUID(),
      zatcaQr:         zatcaRecord?.qr ?? null,
    });

    await tx.insert(journalEntries).values({
      id:                 jeId,
      agencyId:           r.agencyId,
      entryNumber:        jeNumber,
      date:               today,
      descriptionAr:      `فاتورة دورية ${invoiceNumber} — ${buyer}`,
      source:             'invoice',
      sourceId:           invId,
      isPosted:           true,
      totalDebitHalalas:  totalHalalas,
      totalCreditHalalas: totalHalalas,
      createdBy:          userId ?? r.createdBy ?? 'system',
    });

    type JLine = {
      id: string; entryId: string; agencyId: string;
      accountCode: string; accountNameAr: string; accountNameEn: string;
      debitHalalas: number; creditHalalas: number; sortOrder: number;
    };
    const jLines: JLine[] = [
      { id: crypto.randomUUID(), entryId: jeId, agencyId: r.agencyId, accountCode: AC.receivable.code, accountNameAr: AC.receivable.ar, accountNameEn: AC.receivable.en, debitHalalas: totalHalalas, creditHalalas: 0,               sortOrder: 1 },
      { id: crypto.randomUUID(), entryId: jeId, agencyId: r.agencyId, accountCode: AC.revenue.code,    accountNameAr: AC.revenue.ar,    accountNameEn: AC.revenue.en,    debitHalalas: 0,            creditHalalas: subtotalHalalas, sortOrder: 2 },
    ];
    if (vatHalalas > 0) {
      jLines.push({ id: crypto.randomUUID(), entryId: jeId, agencyId: r.agencyId, accountCode: AC.vatPayable.code, accountNameAr: AC.vatPayable.ar, accountNameEn: AC.vatPayable.en, debitHalalas: 0, creditHalalas: vatHalalas, sortOrder: 3 });
    }
    await tx.insert(journalLines).values(jLines);
    await tx.insert(auditLog).values({
      id: crypto.randomUUID(), agencyId: r.agencyId, userId: userId ?? r.createdBy ?? 'system',
      action: 'create', resource: 'invoice', resourceId: invId,
      after: { source: 'recurring', recurringId: r.id, dueDate: r.nextIssueAt, channel: userId ? 'manual' : 'scheduler' },
    });
    return { invoiceId: invId, invoiceNumber };
  });
}
