import { NextResponse } from 'next/server';
import { eq, and, lt, or, isNull, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { tickets, ticketCoupons, pnrRecords } from '@/lib/schema';
import { logTravelEvent } from '@/lib/travel-event-log';
import { logProviderSync } from '@/lib/provider-sync-log';
import { resolveFlightProviderByCode } from '@/lib/provider-factory';
import { generateDueRecurringInvoices } from '@/lib/recurring';
import { recognizeDueRevenue } from '@/lib/revenue-recognition';
import { markOverdueInstallments } from '@/lib/payment-plans';
import { requireCronAuth } from '@/lib/cron-auth';
import type { ExchangeResult } from '@/lib/providers/types';

// Both vercel.json files schedule this route at 03:00 UTC daily.
// Authorization: Bearer ${CRON_SECRET}
// CRON_SECRET is required in every environment — missing/invalid → 401 (fail closed)
//
// Heals all pending_* tickets where Phase 3 (local transaction) failed
// after the provider call (Phase 2) already succeeded.
//
// Dispatch map:
//   pending          → recoverIssuance   (call retrievePNR to get ticketNumber)
//   pending_void     → recoverVoid       (call retrievePNR to verify void)
//   pending_refund   → recoverRefund     (call retrievePNR to verify refund)
//   pending_exchange → recoverExchange   (use stored payload OR call retrievePNR)
//
// Orphan policy (attempts >= 20, counting only deterministic provider checks):
//   pending          → manual_review (issuance unconfirmed — never auto-void; an
//                                      operator must verify against the BSP)
//   pending_void     → void          (provider void likely succeeded)
//   pending_refund   → active        (preserve ticket, admin must verify)
//   pending_exchange → active        (preserve ticket, admin must verify)

const RECOVERABLE = ['pending', 'pending_void', 'pending_refund', 'pending_exchange'] as const;
const MAX_ATTEMPTS = 20;

// Cron healing job — raise the function ceiling (Hobby max is 60s) so a batch of
// serial provider round-trips isn't killed at the ~10s default. The ticket loop is
// additionally bounded by RUN_BUDGET_MS (below the ceiling) to leave headroom for
// the final DB writes + response; any tickets not reached this run keep their prior
// lastReconciliationAt and are retried on the next run (B5).
export const maxDuration = 60;
const RUN_BUDGET_MS = 50_000;

export async function GET(request: Request) {
  const unauthorized = await requireCronAuth(request, 'reconcile-pending-tickets');
  if (unauthorized) return unauthorized;

  const now                = new Date();

  // Daily batch jobs piggyback on this cron to stay within the Vercel Hobby
  // 2-cron limit. Each is fully isolated in its own try/catch — a failure in
  // one can never affect ticket reconciliation or the other piggybacked jobs.
  let recurring: Awaited<ReturnType<typeof generateDueRecurringInvoices>> = { generated: 0, skipped: 0, errors: 0, invoiceIds: [] };
  try {
    recurring = await generateDueRecurringInvoices(now);
  } catch (err) {
    console.error(JSON.stringify({ event: 'recurring_invoices_in_reconcile_failed', error: String(err) }));
    recurring = { generated: 0, skipped: 0, errors: 1, invoiceIds: [] };
  }

  let recognitionUnavailable = false;
  let revenueRecognition: Awaited<ReturnType<typeof recognizeDueRevenue>> = { recognized: 0, skipped: 0, errors: 0, invoiceIds: [] };
  try {
    revenueRecognition = await recognizeDueRevenue(now, now.getTime() + 40_000);
  } catch (err) {
    console.error(JSON.stringify({ event: 'revenue_recognition_in_reconcile_failed', error: String(err) }));
    recognitionUnavailable = true;
    revenueRecognition = { recognized: 0, skipped: 0, errors: 1, invoiceIds: [] };
  }

  // Finish ticket reconciliation even if retry ordering could not be saved.
  const responseStatus = recognitionUnavailable || revenueRecognition.retrySaveErrors ? 503 : 200;
  let overdueInstallments: { marked: number; errors: number } = { marked: 0, errors: 0 };
  try {
    overdueInstallments = await markOverdueInstallments(now);
  } catch (err) {
    console.error(JSON.stringify({ event: 'mark_overdue_installments_in_reconcile_failed', error: String(err) }));
    overdueInstallments = { marked: 0, errors: 1 };
  }

  const graceWindowMs      = 10 * 60 * 1000;   // 10 min — Phase 3 may still be in-flight
  const recentAttemptMs    = 5  * 60 * 1000;   // 5 min  — overlap protection between two cron runs
  const graceDeadline      = new Date(now.getTime() - graceWindowMs);
  const recentAttemptCutoff = new Date(now.getTime() - recentAttemptMs);

  // Only process tickets:
  //   1. Older than the grace window (Phase 3 had time to commit on its own)
  //   2. Not attempted in the last 5 min (prevents double-processing if crons overlap)
  const batch = await db
    .select()
    .from(tickets)
    .where(and(
      inArray(tickets.status, [...RECOVERABLE]),
      lt(tickets.createdAt, graceDeadline),
      or(
        isNull(tickets.lastReconciliationAt),
        lt(tickets.lastReconciliationAt, recentAttemptCutoff),
      ),
    ))
    .limit(50);

  if (batch.length === 0) {
    return NextResponse.json({ reconciled: 0, voided: 0, reset: 0, manualReview: 0, deferred: 0, recurring, revenueRecognition, overdueInstallments }, { status: responseStatus });
  }

  let reconciled   = 0;
  let voided       = 0;
  let reset        = 0;
  let manualReview = 0;
  let deferred     = 0;

  // Stamp lastReconciliationAt WITHOUT counting the attempt — used for transient
  // failures (provider unreachable, credential missing, PNR not found) so a
  // temporary outage can't burn through MAX_ATTEMPTS and force an orphan decision
  // on a ticket that was never actually checked against the provider (HIGH-11).
  const throttle = (id: string) =>
    db.update(tickets).set({ lastReconciliationAt: now, updatedAt: now }).where(eq(tickets.id, id));

  // Resolve each (agency, provider) credential set at most once per run — many
  // pending tickets share the same issuing provider, and resolution hits the
  // credential store. A cached `null` marks a known-bad/unreachable credential so
  // it isn't re-attempted for every ticket in the same run (B5).
  type ResolvedProvider = Awaited<ReturnType<typeof resolveFlightProviderByCode>>;
  const providerCache = new Map<string, ResolvedProvider | null>();
  const resolveProviderCached = async (agencyId: string, issuingProvider: string): Promise<ResolvedProvider | null> => {
    const key = `${agencyId}::${issuingProvider}`;
    const cached = providerCache.get(key);
    if (cached !== undefined) return cached;
    try {
      const resolved = await resolveFlightProviderByCode(issuingProvider, agencyId);
      providerCache.set(key, resolved);
      return resolved;
    } catch {
      providerCache.set(key, null);
      return null;
    }
  };

  for (let i = 0; i < batch.length; i++) {
    const ticket = batch[i]!;

    // Wall-clock budget: stop before we risk a hard function timeout (which would
    // also discard the piggybacked jobs' response). Unreached tickets keep their
    // prior lastReconciliationAt and are processed on the next run.
    if (Date.now() - now.getTime() > RUN_BUDGET_MS) {
      deferred = batch.length - i;
      break;
    }

    try {
      // ── Orphan handling ────────────────────────────────────────────────────
      // Triggered only once a ticket has accrued MAX_ATTEMPTS *real* (deterministic)
      // attempts — the transient skips below never increment the counter.
      if ((ticket.reconciliationAttempts ?? 0) >= MAX_ATTEMPTS) {
        await handleOrphan(ticket, now);
        if (ticket.status === 'pending')           manualReview++;  // issuance unconfirmed → manual review, NEVER auto-void
        else if (ticket.status === 'pending_void') voided++;
        else                                       reset++;
        continue;
      }

      // ── Transient skips: throttle but DON'T count toward MAX_ATTEMPTS ───────
      if (!ticket.issuingProvider) { await throttle(ticket.id); continue; }

      const [pnr] = await db
        .select()
        .from(pnrRecords)
        .where(eq(pnrRecords.id, ticket.pnrId));
      if (!pnr) { await throttle(ticket.id); continue; }

      const resolved = await resolveProviderCached(ticket.agencyId, ticket.issuingProvider);
      if (!resolved) {
        // Credential deactivated / provider unreachable — transient, throttle only.
        await throttle(ticket.id);
        continue;
      }
      const { provider, credentials, providerCode } = resolved;

      // ── Real, deterministic attempt — now count it toward MAX_ATTEMPTS ──────
      await db.update(tickets).set({
        reconciliationAttempts: sql`${tickets.reconciliationAttempts} + 1`,
        lastReconciliationAt:   now,
        updatedAt:              now,
      }).where(eq(tickets.id, ticket.id));

      // ── Dispatch ───────────────────────────────────────────────────────────
      const t0 = Date.now();
      let healed = false;

      switch (ticket.status) {
        case 'pending':
          healed = await recoverIssuance(ticket, pnr, provider, credentials, providerCode, now);
          break;
        case 'pending_void':
          healed = await recoverVoid(ticket, pnr, provider, credentials, providerCode, now);
          break;
        case 'pending_refund':
          healed = await recoverRefund(ticket, pnr, provider, credentials, providerCode, now);
          break;
        case 'pending_exchange':
          healed = await recoverExchange(ticket, pnr, provider, credentials, providerCode, now);
          break;
      }

      const durationMs = Date.now() - t0;

      if (healed) {
        logProviderSync({ agencyId: ticket.agencyId, provider: providerCode, operation: `reconcile_${ticket.status}`, status: 'success', referenceId: ticket.id, durationMs });
        reconciled++;
      } else {
        logProviderSync({ agencyId: ticket.agencyId, provider: providerCode, operation: `reconcile_${ticket.status}`, status: 'failed', referenceId: ticket.id, errorMessage: 'provider state not yet deterministic', durationMs });
      }
    } catch (err) {
      // Single ticket failure must never abort the batch
      console.error(JSON.stringify({ event: 'reconcile_batch_error', ticketId: ticket.id, error: String(err) }));
    }
  }

  return NextResponse.json({ reconciled, voided, reset, manualReview, deferred, recurring, revenueRecognition, overdueInstallments }, { status: responseStatus });
}

// ── Handlers ─────────────────────────────────────────────────────────────────

async function recoverIssuance(
  ticket: typeof tickets.$inferSelect,
  pnr:    typeof pnrRecords.$inferSelect,
  provider: Awaited<ReturnType<typeof resolveFlightProviderByCode>>['provider'],
  credentials: unknown,
  providerCode: string,
  now: Date,
): Promise<boolean> {
  const pnrData = await provider.retrievePNR(pnr.pnrCode, credentials);

  const match = pnrData.passengers.find(
    (p) => p.name.toUpperCase() === ticket.passengerName.toUpperCase(),
  );
  if (!match?.ticketNumber) return false;   // not yet issued at provider

  await db.transaction(async (tx) => {
    await tx.update(tickets).set({
      status:       'active',
      ticketNumber: match.ticketNumber!,
      issuedAt:     now,
      updatedAt:    now,
    }).where(eq(tickets.id, ticket.id));

    const existing = await tx
      .select({ id: ticketCoupons.id })
      .from(ticketCoupons)
      .where(eq(ticketCoupons.ticketId, ticket.id));

    if (existing.length === 0 && pnrData.segments.length > 0) {
      await tx.insert(ticketCoupons).values(
        pnrData.segments.map((_, idx) => ({
          id:           crypto.randomUUID(),
          ticketId:     ticket.id,
          segmentIndex: idx,
          couponStatus: 'open' as const,
        })),
      );
    }

    if (pnr.status !== 'ticketed') {
      await tx.update(pnrRecords).set({ status: 'ticketed', updatedAt: now })
        .where(eq(pnrRecords.id, ticket.pnrId));
    }
  });

  void logTravelEvent({ agencyId: ticket.agencyId, eventType: 'ticket_reconciled', provider: providerCode, resourceId: ticket.id, resourceType: 'ticket', actorId: 'system', payload: { op: 'issuance', ticketNumber: match.ticketNumber, pnrCode: pnr.pnrCode } });
  return true;
}

async function recoverVoid(
  ticket: typeof tickets.$inferSelect,
  pnr:    typeof pnrRecords.$inferSelect,
  provider: Awaited<ReturnType<typeof resolveFlightProviderByCode>>['provider'],
  credentials: unknown,
  providerCode: string,
  now: Date,
): Promise<boolean> {
  const pnrData = await provider.retrievePNR(pnr.pnrCode, credentials);

  // If ticket number is NOT in any passenger's ticketNumber → provider voided it
  const stillActive = pnrData.passengers.some(
    (p) => p.ticketNumber === ticket.ticketNumber,
  );

  if (stillActive) {
    // Provider still shows it as active — void may not have gone through
    // Reset to active so the user can retry
    await db.update(tickets).set({ status: 'active', updatedAt: now })
      .where(eq(tickets.id, ticket.id));
    void logTravelEvent({ agencyId: ticket.agencyId, eventType: 'ticket_reconciled', provider: providerCode, resourceId: ticket.id, resourceType: 'ticket', actorId: 'system', payload: { op: 'void_reset_to_active', reason: 'ticket_still_at_provider' } });
    return true;
  }

  // Provider confirms void — complete locally
  await db.transaction(async (tx) => {
    await tx.update(tickets).set({
      status:    'void',
      voidedAt:  now,
      voidedBy:  'system',
      updatedAt: now,
    }).where(eq(tickets.id, ticket.id));

    await tx.update(ticketCoupons)
      .set({ couponStatus: 'void', updatedAt: now })
      .where(eq(ticketCoupons.ticketId, ticket.id));
  });

  void logTravelEvent({ agencyId: ticket.agencyId, eventType: 'ticket_reconciled', provider: providerCode, resourceId: ticket.id, resourceType: 'ticket', actorId: 'system', payload: { op: 'void', ticketNumber: ticket.ticketNumber } });
  return true;
}

async function recoverRefund(
  ticket: typeof tickets.$inferSelect,
  pnr:    typeof pnrRecords.$inferSelect,
  provider: Awaited<ReturnType<typeof resolveFlightProviderByCode>>['provider'],
  credentials: unknown,
  providerCode: string,
  now: Date,
): Promise<boolean> {
  const pnrData = await provider.retrievePNR(pnr.pnrCode, credentials);

  // If ticketNumber is gone from PNR → assume refund completed at provider
  const stillPresent = pnrData.passengers.some(
    (p) => p.ticketNumber === ticket.ticketNumber,
  );

  if (stillPresent) return false;   // not yet refunded at provider

  await db.transaction(async (tx) => {
    await tx.update(tickets).set({
      status:     'refunded',
      refundedAt: now,
      updatedAt:  now,
    }).where(eq(tickets.id, ticket.id));

    await tx.update(ticketCoupons)
      .set({ couponStatus: 'refunded', updatedAt: now })
      .where(eq(ticketCoupons.ticketId, ticket.id));
  });

  void logTravelEvent({ agencyId: ticket.agencyId, eventType: 'ticket_reconciled', provider: providerCode, resourceId: ticket.id, resourceType: 'ticket', actorId: 'system', payload: { op: 'refund', ticketNumber: ticket.ticketNumber } });
  return true;
}

async function recoverExchange(
  ticket: typeof tickets.$inferSelect,
  pnr:    typeof pnrRecords.$inferSelect,
  provider: Awaited<ReturnType<typeof resolveFlightProviderByCode>>['provider'],
  credentials: unknown,
  providerCode: string,
  now: Date,
): Promise<boolean> {
  // Fast path: Phase 2 stored the exchange result — replay Phase 3 without provider call
  const payload = ticket.pendingOperationPayload as ExchangeResult | null;

  if (payload?.newTicketNumber) {
    await completeExchange(ticket, payload, pnr, now);
    void logTravelEvent({ agencyId: ticket.agencyId, eventType: 'ticket_reconciled', provider: providerCode, resourceId: ticket.id, resourceType: 'ticket', actorId: 'system', payload: { op: 'exchange_from_payload', newTicketNumber: payload.newTicketNumber } });
    return true;
  }

  // Slow path: no stored payload — call provider to discover new ticket
  const pnrData = await provider.retrievePNR(pnr.pnrCode, credentials);

  const oldGone = !pnrData.passengers.some(
    (p) => p.ticketNumber === ticket.ticketNumber,
  );
  if (!oldGone) return false;   // exchange not yet completed at provider

  // Find the new ticket (any ticketNumber that isn't the old one)
  const newPassenger = pnrData.passengers.find(
    (p) => p.ticketNumber && p.ticketNumber !== ticket.ticketNumber,
  );
  if (!newPassenger?.ticketNumber) return false;

  const inferredPayload: ExchangeResult = {
    newTicketNumber: newPassenger.ticketNumber,
    couponStatuses:  pnrData.segments.map(() => 'open' as const),
  };

  await completeExchange(ticket, inferredPayload, pnr, now);
  void logTravelEvent({ agencyId: ticket.agencyId, eventType: 'ticket_reconciled', provider: providerCode, resourceId: ticket.id, resourceType: 'ticket', actorId: 'system', payload: { op: 'exchange_from_pnr', newTicketNumber: newPassenger.ticketNumber } });
  return true;
}

async function completeExchange(
  oldTicket: typeof tickets.$inferSelect,
  payload:   ExchangeResult,
  pnr:       typeof pnrRecords.$inferSelect,
  now:       Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    // Mark old ticket exchanged
    await tx.update(tickets).set({
      status:    'exchanged',
      updatedAt: now,
    }).where(eq(tickets.id, oldTicket.id));

    // Old coupons → void
    await tx.update(ticketCoupons)
      .set({ couponStatus: 'void', updatedAt: now })
      .where(eq(ticketCoupons.ticketId, oldTicket.id));

    // Create new ticket
    const newId = crypto.randomUUID();
    const targetPnrId = payload.newPnrId ?? oldTicket.pnrId;

    await tx.insert(tickets).values({
      id:              newId,
      agencyId:        oldTicket.agencyId,
      pnrId:           targetPnrId,
      bookingId:       oldTicket.bookingId,
      customerId:      oldTicket.customerId,
      credentialId:    oldTicket.credentialId,
      issuingProvider: oldTicket.issuingProvider,
      ticketNumber:    payload.newTicketNumber,
      passengerName:   oldTicket.passengerName,
      status:          'active',
      issuedAt:        now,
      fareHalalas:     payload.newFareHalalas   ?? oldTicket.fareHalalas,
      taxHalalas:      payload.newTaxHalalas    ?? oldTicket.taxHalalas,
      totalHalalas:    payload.newTotalHalalas  ?? oldTicket.totalHalalas,
      issuedBy:        'system',
    });

    // Coupons for new ticket
    if (pnr.segments && pnr.segments.length > 0) {
      await tx.insert(ticketCoupons).values(
        pnr.segments.map((_, idx) => ({
          id:           crypto.randomUUID(),
          ticketId:     newId,
          segmentIndex: idx,
          couponStatus: (payload.couponStatuses[idx] ?? 'open') as 'open' | 'used' | 'void' | 'refunded',
        })),
      );
    }
  });
}

async function handleOrphan(
  ticket: typeof tickets.$inferSelect,
  now:    Date,
): Promise<void> {
  let finalStatus: string;
  let eventPayloadReason: string;

  switch (ticket.status) {
    case 'pending':
      // Issuance is UNCONFIRMED: Phase-2 may have succeeded at the BSP (live ticket
      // + charge) even though Phase-3 never completed locally. Auto-voiding here
      // would hide a real, billable ticket → uncollected revenue. Route to manual
      // review instead so an operator verifies against the BSP (HIGH-11).
      finalStatus       = 'manual_review';
      eventPayloadReason = 'orphan_issuance_needs_manual_review';
      break;
    case 'pending_void':
      // Void likely succeeded at provider — complete locally
      finalStatus       = 'void';
      eventPayloadReason = 'orphan_void';
      break;
    case 'pending_refund':
      // Cannot confirm refund — reset to active so admin can verify
      finalStatus       = 'active';
      eventPayloadReason = 'orphan_refund_reset_to_active';
      break;
    case 'pending_exchange':
      // Cannot confirm exchange — reset to active so admin can verify
      finalStatus       = 'active';
      eventPayloadReason = 'orphan_exchange_reset_to_active';
      break;
    default:
      return;
  }

  await db.update(tickets).set({ status: finalStatus, updatedAt: now })
    .where(eq(tickets.id, ticket.id));

  void logTravelEvent({
    agencyId:     ticket.agencyId,
    eventType:    'ticket_reconcile_failed',
    provider:     ticket.issuingProvider ?? undefined,
    resourceId:   ticket.id,
    resourceType: 'ticket',
    actorId:      'system',
    payload:      {
      reason:       eventPayloadReason,
      finalStatus,
      attempts:     MAX_ATTEMPTS,
      pnrId:        ticket.pnrId,
      passengerName: ticket.passengerName,
    },
  });
}
