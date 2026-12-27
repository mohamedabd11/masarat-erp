import { postJournalFunds } from '@/lib/treasury';
import { isStrictIsoDate } from '@/lib/report-dates';
import { NextResponse } from 'next/server';
import { eq, and, desc, gte, lte, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { journalEntries, journalLines, chartOfAccounts } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { assertPeriodOpen } from '@/lib/period-lock';
import { checkRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { validateJournalLines } from '@/lib/journal-validation';
import { requireFeature } from '@/lib/feature-access';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { GL } from '@/lib/gl-accounts';
import { logAudit } from '@/lib/audit';
import { VOUCHER_RECLASSIFICATION } from '@/lib/voucher-reclassification';

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE     = 500;


export async function POST(request: Request) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    await requireFeature(agencyId, 'accounting', db);

    const rl = await checkRateLimit(`${agencyId}:${getClientIp(request)}`, 'financial');
    if (!rl.success) {
      return NextResponse.json(
        { error: 'تجاوزت الحد المسموح به من الطلبات. حاول مرة أخرى بعد دقيقة.' },
        { status: 429, headers: rateLimitHeaders(rl) },
      );
    }
    const body = await request.json() as {
      date: string;
      descriptionAr?: string;
      descriptionEn?: string;
      reference?: string | null;
      source?: string;
      sourceId?: string;
      isPosted?: boolean;
      lines: Array<{
        accountCode: string;
        bankAccountId?: string;
        accountNameAr: string;
        accountNameEn?: string;
        debitHalalas: number;
        creditHalalas: number;
        memo?: string;
      }>;
    };

    if (body.source === 'closing') {
      return NextResponse.json({ error: 'قيد الإقفال مخصص لإقفال السنة المالية' }, { status: 400 });
    }
    if (body.source === 'manual_reversal' || body.source === VOUCHER_RECLASSIFICATION || body.source === 'owner_funding' || body.source === 'customer_opening' || body.source === 'customer_opening_reversal') {
      return NextResponse.json({ error: 'استخدم إجراء تصحيح السند أو إثبات التمويل المخصص' }, { status: 400 });
    }
    if (!body.date || !isStrictIsoDate(body.date)) {
      return NextResponse.json({ error: 'التاريخ مطلوب بصيغة YYYY-MM-DD' }, { status: 400 });
    }

    // ── Core invariant: validate double-entry before any DB write ────────────
    // totals are computed from lines — client-supplied header totals are ignored.
    let computedDebit: number;
    let computedCredit: number;
    try {
      const totals = validateJournalLines(body.lines ?? []);
      computedDebit  = totals.totalDebit;
      computedCredit = totals.totalCredit;
    } catch (ve) {
      return NextResponse.json({ error: (ve as Error).message }, { status: 422 });
    }

    // ── Verify every account code exists in this agency's chart of accounts ──
    // Prevents manual entries from posting to non-existent/typo'd accounts, which
    // would silently distort the trial balance and financial statements.
    const codes = (body.lines ?? []).map((l) => l.accountCode);
    let postingNames = new Map<string, { ar: string; en: string }>();
    if (codes.length > 0) {
      const found = await db
        .select({
          code: chartOfAccounts.code,
          nameAr: chartOfAccounts.nameAr,
          nameEn: chartOfAccounts.nameEn,
          isActive: chartOfAccounts.isActive,
          allowDirectEntry: chartOfAccounts.allowDirectEntry,
        })
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.agencyId, agencyId), inArray(chartOfAccounts.code, codes)));
      postingNames = new Map(found.map(row => [row.code, { ar: row.nameAr, en: row.nameEn ?? row.nameAr }]));
      const foundCodes = new Set(postingNames.keys());
      const missing    = [...new Set(codes.filter((c) => !foundCodes.has(c)))];
      if (missing.length > 0) {
        return NextResponse.json(
          { error: `الحسابات التالية غير موجودة في الدليل: ${missing.join(', ')}` },
          { status: 422 },
        );
      }
      const nonPosting = found
        .filter(account => account.isActive === false || account.allowDirectEntry === false)
        .map(account => account.code);
      if (nonPosting.length > 0) {
        return NextResponse.json(
          { error: `الحسابات التالية تجميعية أو غير نشطة ولا تقبل قيوداً مباشرة: ${nonPosting.join(', ')}` },
          { status: 422 },
        );
      }
    }

    const id   = crypto.randomUUID();
    const year = new Date(body.date).getFullYear();

    // validateJournalLines above already rejected any |diff| > 1 halala (422), so a
    // nonzero diff here is a genuine ±1 rounding remainder. Route it to the
    // dedicated rounding account (8399) instead of silently inflating the largest
    // real line (MED-10), so the remainder is visible and never distorts a
    // revenue/expense balance.
    const lines = (body.lines ?? []).map(line => {
      const account = postingNames.get(line.accountCode);
      return { ...line, accountNameAr: account?.ar ?? line.accountNameAr,
        accountNameEn: account?.en ?? line.accountNameEn };
    });
    const diff  = computedDebit - computedCredit;
    if (diff !== 0 && lines.length > 0) {
      lines.push({
        accountCode:   GL.roundingDifference.code,
        accountNameAr: GL.roundingDifference.ar,
        accountNameEn: GL.roundingDifference.en,
        debitHalalas:  diff < 0 ? -diff : 0,   // credit-heavy entry → add a debit
        creditHalalas: diff > 0 ?  diff : 0,   // debit-heavy entry  → add a credit
        memo:          'فرق تقريب / rounding difference',
      });
      if (diff > 0) computedCredit += diff; else computedDebit += -diff;
    }

    const entryNumber = await db.transaction(async (tx) => {
      // Period lock must be checked inside the transaction (with tx) so a
      // concurrent lock cannot slip a posting into a just-closed period.
      await assertPeriodOpen(agencyId, body.date, tx);

      if (body.isPosted ?? true) await postJournalFunds(tx, agencyId, id, body.date, lines);
      const entryNumber = await getNextJournalNumber(agencyId, year, tx);

      await tx.insert(journalEntries).values({
        id,
        agencyId,
        entryNumber,
        date:               body.date,
        descriptionAr:      body.descriptionAr ?? null,
        descriptionEn:      body.descriptionEn ?? null,
        reference:          body.reference ?? null,
        source:             body.source ?? 'manual',
        sourceId:           body.sourceId ?? null,
        isPosted:           body.isPosted ?? true,
        totalDebitHalalas:  computedDebit,
        totalCreditHalalas: computedCredit,
        createdBy:          uid,
      });

      if (lines.length) {
        await tx.insert(journalLines).values(
          lines.map((l, idx) => ({
            id:            crypto.randomUUID(),
            entryId:       id,
            agencyId,
            accountCode:   l.accountCode,
            accountNameAr: l.accountNameAr,
            accountNameEn: l.accountNameEn ?? l.accountNameAr,
            debitHalalas:  l.debitHalalas,
            creditHalalas: l.creditHalalas,
            description:   l.memo ?? null,
            sortOrder:     idx,
          })),
        );
      }
      return entryNumber;
    });

    await logAudit({
      agencyId, userId: uid, action: 'create', resource: 'journal_entry',
      resourceId: id,
      after: { entryNumber, date: body.date, source: body.source ?? 'manual', lineCount: lines.length, totalDebit: computedDebit },
    });

    return NextResponse.json({ success: true, id, entryNumber });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'journal_create_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    await requireFeature(agencyId, 'accounting', db);
    const url       = new URL(request.url);
    const fromDate  = url.searchParams.get('from')  ?? undefined;
    const toDate    = url.searchParams.get('to')    ?? undefined;
    const journalId = url.searchParams.get('id')?.trim();
    const withLines = url.searchParams.get('lines') === '1';
    const pageStr   = url.searchParams.get('page');
    const limitStr  = url.searchParams.get('limit');
    const page      = Math.max(1, parseInt(pageStr  ?? '1',   10) || 1);
    const pageSize  = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(limitStr ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset    = (page - 1) * pageSize;

    const conditions = [eq(journalEntries.agencyId, agencyId)];
    if (journalId) conditions.push(eq(journalEntries.id, journalId));
    if (fromDate) conditions.push(gte(journalEntries.date, fromDate));
    if (toDate)   conditions.push(lte(journalEntries.date, toDate));

    const [summary] = await db.select({
      total: sql<number>`count(*)::int`,
      totalDebit: sql<number>`coalesce(sum(${journalEntries.totalDebitHalalas}),0)::double precision`,
      totalCredit: sql<number>`coalesce(sum(${journalEntries.totalCreditHalalas}),0)::double precision`,
      balanced: sql<number>`count(*) filter (where ${journalEntries.isPosted} and ${journalEntries.totalDebitHalalas}=${journalEntries.totalCreditHalalas})::int`,
      drafts: sql<number>`count(*) filter (where not ${journalEntries.isPosted})::int`,
    }).from(journalEntries).where(and(...conditions));
    const pagination = { page, pageSize, total: summary?.total ?? 0,
      totalPages: Math.ceil((summary?.total ?? 0) / pageSize) };

    const entries = await db
      .select()
      .from(journalEntries)
      .where(and(...conditions))
      .orderBy(desc(journalEntries.date), desc(journalEntries.createdAt), desc(journalEntries.id))
      .limit(pageSize)
      .offset(offset);

    if (!withLines) {
      return NextResponse.json({ entries, page, pageSize, summary, pagination });
    }

    // Fetch lines for all entries in one query
    const entryIds = entries.map(e => e.id);
    if (entryIds.length === 0) return NextResponse.json({ entries: [], summary, pagination });

    const lines = await db
      .select()
      .from(journalLines)
      .where(and(eq(journalLines.agencyId, agencyId), inArray(journalLines.entryId, entryIds)));

    const linesMap = new Map<string, typeof lines>();
    for (const l of lines) {
      const arr = linesMap.get(l.entryId) ?? [];
      arr.push(l);
      linesMap.set(l.entryId, arr);
    }

    const reversalLinks = await db.select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber, original: journalEntries.sourceId })
      .from(journalEntries).where(and(eq(journalEntries.agencyId, agencyId),
        eq(journalEntries.source, 'manual_reversal'), inArray(journalEntries.sourceId, entryIds)));
    const reversals = new Map(reversalLinks.map(row => [row.original, row]));

    const result = entries.map(e => ({
      ...e,
      reversedByNumber: reversals.get(e.id)?.entryNumber ?? null,
      reversedById: reversals.get(e.id)?.id ?? null,
      lines: (linesMap.get(e.id) ?? []).sort((a, b) => a.sortOrder - b.sortOrder),
    }));

    return NextResponse.json({ entries: result, page, pageSize, summary, pagination });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
