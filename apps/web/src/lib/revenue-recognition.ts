import { todayIsoDate } from '@/lib/report-dates';
import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { db, type Tx } from './db';
import { withAgencyContext } from './db-context';
import { invoices, bookings, journalEntries, journalLines, idempotencyKeys, agencyCounters } from './schema';
import { BusinessError } from './api-auth';
import { getNextJournalNumber } from './invoice-counter';
import { assertPeriodOpen } from './period-lock';
import { reversalBasis } from './recognition-reversal';
import { GL } from './gl-accounts';
import { buildRevenueRecognitionLines } from './payment-journal';
import { isStrictIsoDate } from './report-dates';

export interface RevenueRecognitionResult {
  recognized: number;
  skipped: number;
  errors: number;
  invoiceIds: string[];
  deferredByBudget?: number;
  retrySaveErrors?: number;
  retryFallbackSaved?: number;
  retryInvoiceSaved?: number;
  retryPriorityLost?: number;
  oldestDueDate?: string;
}

// Delivery date determines recognition. Overdue only describes collection.
function dueOn(today: string) {
  return and(
    inArray(invoices.type, ['380', '388']),
    inArray(invoices.status, ['issued', 'partial', 'paid', 'overdue']),
    isNotNull(invoices.deferredUntil), lte(invoices.deferredUntil, today),
    isNull(invoices.revenueRecognizedAt),
  );
}

function inconsistent(): never {
  throw new BusinessError('تعذر مطابقة الإيراد المؤجل مع الحجز والقيد الأصلي. يلزم التحقق المحاسبي.', 409);
}

// The issuance journal defers only principal sales. Supplier pass-through,
// agent fees and VAT are never part of the 3201 release.
async function outstanding(tx: Tx, agencyId: string, inv: typeof invoices.$inferSelect) {
  if (!inv.journalEntryId || !inv.deferredUntil || !isStrictIsoDate(inv.deferredUntil)) inconsistent();
  if (inv.bookingId !== null) {
    const [booking] = await tx.select({ id: bookings.id }).from(bookings)
      .where(and(eq(bookings.id, inv.bookingId), eq(bookings.agencyId, agencyId))).for('share');
    if (!booking) inconsistent();
  }

  const lines = await tx.select({
    accountCode: journalLines.accountCode, accountNameAr: journalLines.accountNameAr,
    accountNameEn: journalLines.accountNameEn, debitHalalas: journalLines.debitHalalas,
    creditHalalas: journalLines.creditHalalas,
  }).from(journalLines).where(and(eq(journalLines.agencyId, agencyId),
    eq(journalLines.entryId, inv.journalEntryId)));
  // The conditional UPDATE just set the marker. Validate the pre-claim state
  // with the same posted-document checks used by the two reversal routes.
  const { history } = await reversalBasis(tx, agencyId, { ...inv, revenueRecognizedAt: null }, lines);
  const initial = lines.filter(l => l.accountCode === GL.deferredRevenue.code)
    .reduce((sum, l) => sum + l.creditHalalas, 0);
  return initial - (history.reversed.get(GL.deferredRevenue.code) ?? 0);
}

async function postOne(tx: Tx, agencyId: string, id: string, userId: string, now: Date) {
  const today = todayIsoDate(now);
  await assertPeriodOpen(agencyId, today, tx);
  // Recheck status, type, date and agency under the write lock. Any failure
  // after this point rolls the claim and the journal back together.
  const [inv] = await tx.update(invoices).set({ revenueRecognizedAt: today, recognitionRetryAt: null, updatedAt: now })
    .where(and(eq(invoices.id, id), eq(invoices.agencyId, agencyId), dueOn(today))).returning();
  if (!inv) return null;
  const amount = await outstanding(tx, agencyId, inv);
  // Both manual and scheduled claims clear only this invoice's retry state.
  // Keep cleanup in the same transaction so rollback leaves it retryable.
  const failedKey = and(eq(idempotencyKeys.id, retryKey(id)),
    eq(idempotencyKeys.agencyId, agencyId), eq(idempotencyKeys.status, 'failed'));
  // The invoice lock also serializes recordFailure. A fresh invoice should
  // not depend on the ability to delete unrelated retry records.
  const [retry] = await tx.select({ id: idempotencyKeys.id }).from(idempotencyKeys).where(failedKey);
  if (retry) await tx.delete(idempotencyKeys).where(failedKey);
  const fallback = fallbackFilter(agencyId, id);
  const [backup] = await tx.select({ id: agencyCounters.counterType }).from(agencyCounters).where(fallback);
  if (backup) await tx.delete(agencyCounters).where(fallback);
  if (amount === 0) return 'offset' as const;

  const entryId = crypto.randomUUID();
  const entryNumber = await getNextJournalNumber(agencyId, now.getUTCFullYear(), tx);
  await tx.insert(journalEntries).values({
    id: entryId, agencyId, entryNumber, date: today,
    descriptionAr: `إثبات إيراد مؤجل - فاتورة ${inv.invoiceNumber}`,
    descriptionEn: `Revenue recognition - Invoice ${inv.invoiceNumber}`,
    source: 'invoice', sourceId: inv.id, isPosted: true,
    totalDebitHalalas: amount, totalCreditHalalas: amount, createdBy: userId,
  });
  const lines = buildRevenueRecognitionLines(amount, 'principal');
  await tx.insert(journalLines).values(lines.map((l, i) => ({
    id: crypto.randomUUID(), entryId, agencyId, accountCode: l.code,
    accountNameAr: l.ar, accountNameEn: l.en, debitHalalas: l.dr, creditHalalas: l.cr, sortOrder: i + 1,
  })));
  return { id: inv.id, invoiceNumber: inv.invoiceNumber, amountHalalas: amount, journalEntryId: entryId };
}

// Keep a manual selection atomic. A failed item rolls back the entire selection.
export function recognizeAgencyRevenue(agencyId: string, uid: string, ids?: string[], now = new Date()) {
  return withAgencyContext(agencyId, async tx => {
    const due = await tx.select({ id: invoices.id }).from(invoices)
      .where(and(eq(invoices.agencyId, agencyId), dueOn(todayIsoDate(now)),
        ids ? inArray(invoices.id, ids) : undefined)).orderBy(asc(invoices.id));
    const recognized = [];
    for (const inv of due) {
      const posted = await postOne(tx, agencyId, inv.id, uid, now);
      if (posted && posted !== 'offset') recognized.push(posted);
    }
    return recognized;
  });
}

// A failed job must not occupy the first page on every invocation. Keep one
// retry record per invoice using the existing failed-operation store. It only
// influences priority. The conditional invoice update remains the posting guard.
const retryPrefix = 'job:recognize-revenue:';
const retryKey = (id: string) => retryPrefix + id;

// Reserved operational counter, distinct from all yearly financial sequences.
// It holds the last failed attempt in epoch milliseconds only while the normal
// retry store cannot be written. Never change invoice dates to move a queue.
const fallbackPrefix = 'job:revenue-retry-ms:';
const fallbackFilter = (agencyId: string, id: string) => and(
  eq(agencyCounters.agencyId, agencyId), eq(agencyCounters.counterType, fallbackPrefix + id),
);

async function recordFailure(agencyId: string, id: string, today: string, fallback = false) {
  return withAgencyContext(agencyId, async tx => {
    // The invoice may have been recognized, cancelled or rescheduled after rollback.
    const [pending] = await tx.select({ id: invoices.id }).from(invoices).where(and(
      eq(invoices.id, id), eq(invoices.agencyId, agencyId), dueOn(today),
    )).for('update');
    if (!pending) return false;
    if (fallback) {
      const currentValue = sql`floor(extract(epoch from clock_timestamp()) * 1000)::bigint`;
      await tx.insert(agencyCounters)
        .values({ agencyId, counterType: fallbackPrefix + id, currentValue })
        .onConflictDoUpdate({
          target: [agencyCounters.agencyId, agencyCounters.counterType],
          set: { currentValue },
        });
      return true;
    }
    const attempt = {
      status: 'failed',
      createdAt: sql`clock_timestamp() at time zone 'UTC'`,
      expiresAt: sql`(clock_timestamp() at time zone 'UTC') + interval '30 days'`,
    };
    const [saved] = await tx.insert(idempotencyKeys).values({ id: retryKey(id), agencyId, ...attempt })
      .onConflictDoUpdate({
        target: idempotencyKeys.id, set: attempt,
        setWhere: and(eq(idempotencyKeys.agencyId, agencyId), eq(idempotencyKeys.status, 'failed')),
      }).returning({ id: idempotencyKeys.id });
    if (!saved) throw new Error('Retry record conflict');
    return true;
  });
}

// Last resort for a sustained outage of both priority stores. The conditional
// UPDATE serializes with posting and changes no accounting amount or business date.
function deferOnInvoice(agencyId: string, id: string, today: string) {
  return withAgencyContext(agencyId, async tx => {
    const [row] = await tx.update(invoices).set({
      recognitionRetryAt: sql`clock_timestamp() at time zone 'UTC'`,
    }).where(and(eq(invoices.id, id), eq(invoices.agencyId, agencyId), dueOn(today)))
      .returning({ id: invoices.id });
    return !!row;
  });
}

// Oldest queued attempt first, across invocations and processes. New work
// enters with its creation time. Rejected items move behind existing work,
// but remain eligible for retry after an operator corrects the source data.
export async function recognizeDueRevenue(now = new Date(), deadline = Date.now() + 40_000): Promise<RevenueRecognitionResult> {
  const today = todayIsoDate(now);
  const fallbackTime = sql`timestamp 'epoch' + ${agencyCounters.currentValue} * interval '1 millisecond'`;
  const utc = sql`now() at time zone 'UTC'`;
  const due = await db.select({
    id: invoices.id, agencyId: invoices.agencyId,
    oldest: sql<string>`min(${invoices.deferredUntil}) over ()`,
  }).from(invoices).leftJoin(idempotencyKeys, and(
    eq(idempotencyKeys.id, sql`${retryPrefix} || ${invoices.id}`),
    eq(idempotencyKeys.agencyId, invoices.agencyId), eq(idempotencyKeys.status, 'failed'),
  )).leftJoin(agencyCounters, and(
    eq(agencyCounters.agencyId, invoices.agencyId),
    eq(agencyCounters.counterType, sql`${fallbackPrefix} || ${invoices.id}`),
  )).where(dueOn(today))
    .orderBy(sql`greatest(${invoices.createdAt},
      case when ${idempotencyKeys.expiresAt} > (${utc}) then ${idempotencyKeys.createdAt} end,
      case when ${invoices.recognitionRetryAt} > (${utc}) - interval '30 days' then ${invoices.recognitionRetryAt} end,
      case when ${fallbackTime} > (${utc}) - interval '30 days' then ${fallbackTime} end)`,
      asc(invoices.deferredUntil), asc(invoices.agencyId), asc(invoices.id))
    .limit(200);
  const out: RevenueRecognitionResult = { recognized: 0, skipped: 0, errors: 0, invoiceIds: [] };
  if (due.length) out.oldestDueDate = due[0]!.oldest;
  for (const [index, inv] of due.entries()) {
    if (Date.now() >= deadline) {
      out.deferredByBudget = due.length - index;
      break;
    }
    try {
      const posted = await withAgencyContext(inv.agencyId,
        tx => postOne(tx, inv.agencyId, inv.id, 'system', now));
      if (!posted || posted === 'offset') { out.skipped++; continue; }
      out.recognized++;
      out.invoiceIds.push(posted.id);
    } catch (err) {
      out.errors++;
      console.error(JSON.stringify({ event: 'revenue_recognition_failed', invoiceId: inv.id,
        agencyId: inv.agencyId, error: String(err) }));
      // The failed posting has rolled back. Failure to save retry priority must
      // not roll back another invoice or prevent processing the rest of this page.
      try { await recordFailure(inv.agencyId, inv.id, today); }
      catch {
        out.retrySaveErrors = (out.retrySaveErrors ?? 0) + 1;
        console.error(JSON.stringify({ event: 'recognition_retry_not_saved', invoiceId: inv.id }));
        // A failed SQL statement aborts its transaction. Reacquire the original
        // lock in a separate transaction and recheck concurrent success.
        try {
          if (await recordFailure(inv.agencyId, inv.id, today, true)) {
            out.retryFallbackSaved = (out.retryFallbackSaved ?? 0) + 1;
          }
        } catch {
          try {
            if (await deferOnInvoice(inv.agencyId, inv.id, today)) {
              out.retryInvoiceSaved = (out.retryInvoiceSaved ?? 0) + 1;
            }
          } catch {
            out.retryPriorityLost = (out.retryPriorityLost ?? 0) + 1;
          }
        }
      }
    }
  }
  if (out.retryPriorityLost) {
    console.error(JSON.stringify({ event: 'recognition_retry_priority_lost',
      count: out.retryPriorityLost, recognized: out.recognized, oldestDueDate: out.oldestDueDate }));
  }
  return out;
}
