/**
 * GET  /api/accounting/periods          — list all periods for the agency
 * POST /api/accounting/periods          — lock or unlock a period
 *   body: { year, month, isLocked, notes? }
 *
 * When December is locked, a year-end closing entry is automatically created
 * (idempotent — won't duplicate if December is re-locked).
 * The closing entry zeros revenue and expense account
 * balances for the year and transfers the net income/loss to Retained
 * Earnings (3200).
 */
import { NextResponse } from 'next/server';
import { eq, and, desc, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { getProfitAndLoss } from '@/lib/profit-and-loss';
import { accountingPeriods, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ADMIN_ONLY } from '@/lib/api-auth';
import { requireFeature } from '@/lib/feature-access';
import { logAudit } from '@/lib/audit';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import type { Tx } from '@/lib/db';

// ── Account constants ──────────────────────────────────────────────────────────

const RE = { code: '3200', ar: 'الأرباح المحتجزة', en: 'Retained Earnings' };

// ── Year-end closing entry ────────────────────────────────────────────────────

// Reversals keep the same source so P&L and cash flow exclude both sides.
// sourceId links each reversal to its immutable original.
async function activeClosing(tx: Tx, agencyId: string, year: number) {
  const entries = await tx.select().from(journalEntries).where(and(
    eq(journalEntries.agencyId, agencyId), eq(journalEntries.source, 'closing'),
    eq(journalEntries.isPosted, true),
    sql`${journalEntries.date} between ${year + '-01-01'} and ${year + '-12-31'}`,
  ));
  const reversed = new Set(entries.map(e => e.sourceId).filter(Boolean));
  const active = entries.filter(e => !e.sourceId && !reversed.has(e.id));
  if (active.length > 1 || entries.some(e => e.sourceId && !entries.some(o => o.id === e.sourceId && !o.sourceId))
    || entries.length !== active.length + 2 * reversed.size) {
    throw new BusinessError('قيود الإقفال تحتاج مراجعة قبل تغيير الفترة', 409);
  }
  return active[0];
}

async function reverseClosing(tx: Tx, agencyId: string, year: number, uid: string) {
  const original = await activeClosing(tx, agencyId, year);
  if (!original) return;
  const lines = await tx.select().from(journalLines).where(and(
    eq(journalLines.agencyId, agencyId), eq(journalLines.entryId, original.id)));
  const debit = lines.reduce((sum, line) => sum + line.debitHalalas, 0);
  const credit = lines.reduce((sum, line) => sum + line.creditHalalas, 0);
  if (!lines.length || !Number.isSafeInteger(debit) || debit !== credit ||
      debit !== original.totalDebitHalalas || credit !== original.totalCreditHalalas) {
    throw new BusinessError('تعذر مطابقة سطور قيد الإقفال', 409);
  }
  const id = crypto.randomUUID();
  await tx.insert(journalEntries).values({
    id, agencyId, entryNumber: await getNextJournalNumber(agencyId, year, tx),
    date: original.date, source: 'closing', sourceId: original.id, isPosted: true,
    descriptionAr: 'عكس قيد الإقفال ' + original.entryNumber, createdBy: uid,
    totalDebitHalalas: credit, totalCreditHalalas: debit,
  });
  await tx.insert(journalLines).values(lines.map(line => ({
    ...line, id: crypto.randomUUID(), entryId: id,
    debitHalalas: line.creditHalalas, creditHalalas: line.debitHalalas,
  })));
}

async function createYearEndClosingEntry(
  agencyId: string,
  uid:      string,
  year:     number,
  tx:       Tx,
): Promise<void> {
  const yearStart = `${year}-01-01`;
  const yearEnd   = `${year}-12-31`;

  if (await activeClosing(tx, agencyId, year)) return;

  // Match the report's chart-defined account types, even for non-numeric codes.
  const { revenue, expenses, netIncome } = await getProfitAndLoss(tx, agencyId, { from: yearStart, to: yearEnd });
  const jLines = [...revenue, ...expenses].filter(row => row.debit !== row.credit).map(row => ({
    code: row.code, ar: row.nameAr || row.code, en: row.nameEn ?? '',
    dr: Math.max(0, row.credit - row.debit), cr: Math.max(0, row.debit - row.credit),
  }));
  if (!Number.isSafeInteger(netIncome) || jLines.some(l => !Number.isSafeInteger(l.dr) || !Number.isSafeInteger(l.cr))) {
    throw new BusinessError('تعذر حساب قيد الإقفال بدقة', 422);
  }

  if (jLines.length === 0 && netIncome === 0) return; // Nothing to close

  // Transfer net to Retained Earnings
  if (netIncome > 0) {
    jLines.push({ ...RE, dr: 0, cr: netIncome });
  } else if (netIncome < 0) {
    jLines.push({ ...RE, dr: -netIncome, cr: 0 });
  }

  const jeId     = crypto.randomUUID();
  const jeNumber = await getNextJournalNumber(agencyId, year, tx);

  await tx.insert(journalEntries).values({
    id:                 jeId,
    agencyId,
    entryNumber:        jeNumber,
    date:               yearEnd,
    descriptionAr:      `قيد إقفال السنة المالية ${year}`,
    descriptionEn:      `Year-End Closing Entry ${year}`,
    source:             'closing',
    isPosted:           true,
    totalDebitHalalas:  jLines.reduce((s, l) => s + l.dr, 0),
    totalCreditHalalas: jLines.reduce((s, l) => s + l.cr, 0),
    createdBy:          uid,
  });

  for (let i = 0; i < jLines.length; i++) {
    const l = jLines[i]!;
    await tx.insert(journalLines).values({
      id:            crypto.randomUUID(),
      entryId:       jeId,
      agencyId,
      accountCode:   l.code,
      accountNameAr: l.ar,
      accountNameEn: l.en,
      debitHalalas:  l.dr,
      creditHalalas: l.cr,
      sortOrder:     i + 1,
    });
  }
}

// ── Route handlers ────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    await requireFeature(agencyId, 'accounting', db);

    const periods = await db.select().from(accountingPeriods)
      .where(eq(accountingPeriods.agencyId, agencyId))
      .orderBy(desc(accountingPeriods.periodYear), desc(accountingPeriods.periodMonth));

    return NextResponse.json({ periods });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    await requireFeature(agencyId, 'accounting', db);

    const body = await request.json() as {
      year:     number;
      month:    number;
      isLocked: boolean;
      notes?:   string;
    };

    if (!Number.isInteger(body.year) || body.year < 2000 || body.year > 9999 ||
        !Number.isInteger(body.month) || typeof body.isLocked !== 'boolean') {
      return NextResponse.json({ error: 'year, month, isLocked مطلوبة' }, { status: 400 });
    }
    if (body.month < 1 || body.month > 12) {
      return NextResponse.json({ error: 'month يجب أن يكون بين 1 و 12' }, { status: 400 });
    }

    const now      = new Date();
    const periodId = crypto.randomUUID();

    await db.transaction(async (tx: Tx) => {
      // Pair with assertPeriodOpen, including implicit closures in prior years.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${agencyId}), 0)`);
      if (!body.isLocked && body.month !== 12) {
        const [december] = await tx.select({ locked: accountingPeriods.isLocked }).from(accountingPeriods)
          .where(and(eq(accountingPeriods.agencyId, agencyId), eq(accountingPeriods.periodYear, body.year),
            eq(accountingPeriods.periodMonth, 12)));
        if (december?.locked) throw new BusinessError('افتح ديسمبر أولاً لإلغاء الإقفال السنوي', 409);
      }
      await tx.insert(accountingPeriods)
        .values({
          id:          periodId,
          agencyId,
          periodYear:  body.year,
          periodMonth: body.month,
          isLocked:    body.isLocked,
          lockedAt:    body.isLocked ? now : null,
          lockedBy:    body.isLocked ? uid : null,
          notes:       body.notes ?? null,
          createdAt:   now,
          updatedAt:   now,
        })
        .onConflictDoUpdate({
          target: [accountingPeriods.agencyId, accountingPeriods.periodYear, accountingPeriods.periodMonth],
          set: {
            isLocked:  body.isLocked,
            lockedAt:  body.isLocked ? now : null,
            lockedBy:  body.isLocked ? uid : null,
            notes:     body.notes ?? null,
            updatedAt: now,
          },
        });

      if (!body.isLocked && body.month === 12) {
        await reverseClosing(tx, agencyId, body.year, uid);
      }

      // Year-end closing: automatically create the closing entry when December is locked
      if (body.isLocked && body.month === 12) {
        // MED-3: only fire the year-end close once EVERY prior month (Jan–Nov) is
        // locked. Otherwise a late posting into an earlier still-open month would
        // never roll into retained earnings. Blocks the December lock (tx rolls
        // back) until the books are closed sequentially.
        const lockedRows = await tx
          .select({ m: accountingPeriods.periodMonth })
          .from(accountingPeriods)
          .where(and(
            eq(accountingPeriods.agencyId, agencyId),
            eq(accountingPeriods.periodYear, body.year),
            eq(accountingPeriods.isLocked, true),
          ));
        const lockedSet = new Set(lockedRows.map((r) => r.m));
        const missing = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].filter((m) => !lockedSet.has(m));
        if (missing.length > 0) {
          throw new BusinessError(
            `لا يمكن الإقفال السنوي قبل إقفال جميع الأشهر السابقة — الأشهر غير المقفلة: ${missing.join('، ')}`,
            422,
          );
        }
        await createYearEndClosingEntry(agencyId, uid, body.year, tx);
      }
    });

    const action = body.isLocked ? 'lock_period' : 'unlock_period';
    await logAudit({
      agencyId, userId: uid, action: 'update', resource: 'accounting_period',
      resourceId: `${body.year}-${String(body.month).padStart(2, '0')}`,
      after: { action, year: body.year, month: body.month, notes: body.notes },
    });

    const label = `${body.year}/${String(body.month).padStart(2, '0')}`;
    return NextResponse.json({
      success: true,
      message: body.isLocked ? `الفترة ${label} مقفلة` : `الفترة ${label} مفتوحة`,
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'accounting_periods_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
