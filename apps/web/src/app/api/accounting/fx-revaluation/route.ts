/**
 * POST /api/accounting/fx-revaluation
 *
 * IAS 21 Foreign Currency Revaluation.
 *
 * SCOPE (MED-2): currently revalues foreign-currency **bank/cash accounts** only
 * (those carrying an `fxBalanceMinor`). Revaluation of foreign-currency AR/AP
 * monetary balances is NOT yet implemented — it requires per-currency AR/AP
 * balances which the subledger does not track today. Do not assume AR/AP are
 * remeasured here.
 *
 * Creates journal entries for unrealised gains/losses on those bank/cash accounts:
 *   Gain: DR Bank/Cash / CR FX Gain (4900)
 *   Loss: DR FX Loss (5900) / CR Bank/Cash
 *
 * Idempotent per (account, date) — won't duplicate if re-run on the same date.
 *
 * Body: { revaluationDate: YYYY-MM-DD, dryRun?: boolean }
 */
import { NextResponse } from 'next/server';
import { eq, and, ne, sql, inArray } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bankAccounts, exchangeRates, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { logAudit } from '@/lib/audit';
import { GL } from '@/lib/gl-accounts';
import { rateDateStatus, type FxRateEvidence } from '@/lib/fx-evidence';
import { rateProvenance } from '@/lib/fx-provenance';
import { isIsoDateOnly } from '@/lib/fx';

// Use the centralized FX accounts (4900 gain / 5900 loss) — single source of truth.
const FX_GAIN_CODE = GL.fxGain.code;  // 4900
const FX_LOSS_CODE = GL.fxLoss.code;  // 5900

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const body = await request.json() as { revaluationDate?: string; dryRun?: boolean; acknowledgeRateDates?: boolean; reviewedRates?: FxRateEvidence[] };
    const revalDate = body.revaluationDate ?? new Date().toISOString().slice(0, 10);
    const dryRun    = body.dryRun === true;
    if (!isIsoDateOnly(revalDate)) {
      return NextResponse.json({ error: 'تاريخ إعادة التقييم غير صالح' }, { status: 400 });
    }

    // Fetch all non-SAR bank accounts
    const fxAccounts = await db
      .select()
      .from(bankAccounts)
      .where(and(
        eq(bankAccounts.agencyId, agencyId),
        ne(bankAccounts.currency, 'SAR'),
        eq(bankAccounts.isActive, true),
      ));

    if (fxAccounts.length === 0) {
      return NextResponse.json({ message: 'لا توجد حسابات بعملة أجنبية للتقييم', adjustments: [], rateEvidence: [], rateReviewRequired: false });
    }

    // Collect currencies needed
    const currencies = [...new Set(fxAccounts.map(a => a.currency))];

    // Fetch latest exchange rates for these currencies (as of revalDate)
    const rateMap = new Map<string, number>();
    const selectedRates: { id: string; currency: string; rate: number; effectiveDate: string }[] = [];
    for (const ccy of currencies) {
      const [rateRow] = await db
        .select()
        .from(exchangeRates)
        .where(and(
          eq(exchangeRates.agencyId, agencyId),
          eq(exchangeRates.fromCurrency, ccy),
          eq(exchangeRates.toCurrency, 'SAR'),
          eq(exchangeRates.isActive, true),
          sql`${exchangeRates.effectiveDate} <= ${revalDate}`,
        ))
        .orderBy(sql`${exchangeRates.effectiveDate} desc`)
        .limit(1);

      if (rateRow) {
        // Rate is stored as rate × 10000
        rateMap.set(ccy, rateRow.rate);
        selectedRates.push({ id: rateRow.id, currency: ccy, rate: rateRow.rate, effectiveDate: rateRow.effectiveDate });
      }
    }

    const sources = await rateProvenance(agencyId, selectedRates);
    const rateEvidence: FxRateEvidence[] = selectedRates.map(row => ({ ...row, rate: row.rate / 10000,
      ...sources.get(row.id) || { source: 'unrecorded' as const, recordedAt: null }, dateStatus: rateDateStatus(row.effectiveDate, revalDate) }));
    const rateReviewRequired = rateEvidence.some(row => row.dateStatus !== 'same-date' || row.source === 'unrecorded');

    if (!dryRun && body.reviewedRates !== undefined && (!Array.isArray(body.reviewedRates) || body.reviewedRates.length !== rateEvidence.length || rateEvidence.some(rate => !body.reviewedRates!.some(reviewed => reviewed.id === rate.id && reviewed.rate === rate.rate && reviewed.effectiveDate === rate.effectiveDate && reviewed.source === rate.source)))) {
      throw new BusinessError('تغيرت الأسعار أو مصادرها منذ المعاينة. أعد احتساب الفروق / Rates changed since preview; preview again', 409);
    }

    const adjustments: {
      accountId:    string;
      accountName:  string;
      accountType:  string;
      currency:     string;
      balanceFx:    number;
      oldRateSar:   number;
      newRateSar:   number;
      gainLossSar:  number;
    }[] = [];

    for (const acct of fxAccounts) {
      // Only revalue accounts whose foreign-currency balance is actually tracked
      // (set when the account/its transactions are entered in their own currency).
      if (acct.fxBalanceMinor == null) continue;
      const stored = rateMap.get(acct.currency);
      if (!stored || stored <= 0) throw new BusinessError('سعر الصرف غير متوفر للعملة ' + acct.currency, 422);
      if (![stored, acct.fxBalanceMinor, acct.currentBalanceHalalas].every(Number.isSafeInteger)) {
        throw new BusinessError('قيمة إعادة التقييم خارج النطاق', 422);
      }
      const newRate = stored / 10000;
      // Preserve Math.round semantics on signed half-minor units without
      // converting the intermediate product to a floating-point number.
      const scaled = BigInt(acct.fxBalanceMinor) * BigInt(stored);
      const revaluedSar = Number((scaled + (scaled < 0n ? -4999n : 5000n)) / 10000n);
      const gainLoss = revaluedSar - acct.currentBalanceHalalas;
      if (![revaluedSar, gainLoss].every(Number.isSafeInteger)) throw new BusinessError('فرق العملة خارج النطاق', 422);
      if (Math.abs(gainLoss) < 1) continue; // no material change

      adjustments.push({
        accountId:   acct.id,
        accountName: acct.nameAr,
        accountType: acct.type,
        currency:    acct.currency,
        balanceFx:   acct.fxBalanceMinor,
        oldRateSar:  acct.fxBalanceMinor !== 0 ? acct.currentBalanceHalalas / acct.fxBalanceMinor : 0,
        newRateSar:  newRate,
        gainLossSar: gainLoss,
      });
    }

    if (adjustments.length === 0 || dryRun) {
      return NextResponse.json({ dryRun, revaluationDate: revalDate, adjustments, rateEvidence, rateReviewRequired });
    }

    // Validate the whole batch under ordered row locks before issuing any
    // journal number. A conflict on any member rolls back all adjustments.
    const createdEntries = await db.transaction(async tx => {
      await assertPeriodOpen(agencyId, revalDate, tx);
      if (rateReviewRequired && body.acknowledgeRateDates !== true) throw new BusinessError('راجع تواريخ ومصادر أسعار الصرف واعتمدها قبل الترحيل / Review and acknowledge the rate dates and sources before posting', 422);
      const lockedRates = await tx.select().from(exchangeRates).where(and(eq(exchangeRates.agencyId, agencyId), inArray(exchangeRates.id, selectedRates.map(row => row.id)))).orderBy(exchangeRates.id).for('share');
      if (selectedRates.some(original => !lockedRates.some(row => row.id === original.id && row.rate === original.rate && row.effectiveDate === original.effectiveDate && row.isActive))) {
        throw new BusinessError('تغير سعر الصرف أثناء المعاينة. أعد احتساب الفروق / Rate changed; run the preview again', 409);
      }
      const locked = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.agencyId,agencyId),
        ne(bankAccounts.currency,'SAR'),eq(bankAccounts.isActive,true))).orderBy(bankAccounts.id).for('update');
      const byId = new Map(locked.map(row=>[row.id,row]));
      if (locked.length !== fxAccounts.length || fxAccounts.some(orig=>{
        const row = byId.get(orig.id);
        return !row || row.currency !== orig.currency || row.type !== orig.type ||
          row.fxBalanceMinor !== orig.fxBalanceMinor || row.currentBalanceHalalas !== orig.currentBalanceHalalas;
      })) throw new BusinessError('تغير رصيد الحساب أثناء التقييم. أعد احتساب الفروق',409);
      const ids:string[] = [];
      for (const adj of adjustments) {
        const isGain = adj.gainLossSar > 0;
        const absAmount = Math.abs(adj.gainLossSar);
        const bankGl = (adj.accountType === 'cash' || adj.accountType === 'petty_cash') ? GL.cash : GL.bank;
        const entryId = crypto.randomUUID();
        const entryNumber = await getNextJournalNumber(agencyId, Number(revalDate.slice(0,4)), tx);

        const claimed = await tx.insert(journalEntries).values({
          id:              entryId,
          agencyId,
          entryNumber,
          date:            revalDate,
          descriptionAr:   `إعادة تقييم ${adj.currency} — ${adj.accountName}`,
          descriptionEn:   `FX Revaluation ${adj.currency} — ${adj.accountName}`,
          reference:       `FX-${revalDate}`,
          source:          'fx_revaluation',
          sourceId:        adj.accountId,
          isPosted:        true,
          totalDebitHalalas:  absAmount,
          totalCreditHalalas: absAmount,
          createdBy:       uid,
        }).onConflictDoNothing().returning({ id: journalEntries.id });
        if (claimed.length === 0) throw new BusinessError('تعارض مع قيد مسجل سابقًا. راجع تقييم الفترة', 409);

        // Gain: DR Bank / CR FX Gain
        // Loss: DR FX Loss / CR Bank
        await tx.insert(journalLines).values([
          {
            id:             crypto.randomUUID(),
            entryId,
            agencyId,
            accountCode:    isGain ? bankGl.code : FX_LOSS_CODE,
            accountNameAr:  isGain ? bankGl.ar   : 'خسائر فروق العملة',
            accountNameEn:  isGain ? bankGl.en   : 'FX Exchange Loss',
            debitHalalas:   absAmount,
            creditHalalas:  0,
            description:    `${adj.currency} revaluation ${revalDate}`,
            sortOrder:      1,
          },
          {
            id:             crypto.randomUUID(),
            entryId,
            agencyId,
            accountCode:    isGain ? FX_GAIN_CODE : bankGl.code,
            accountNameAr:  isGain ? 'أرباح فروق العملة' : bankGl.ar,
            accountNameEn:  isGain ? 'FX Exchange Gain'   : bankGl.en,
            debitHalalas:   0,
            creditHalalas:  absAmount,
            description:    `${adj.currency} revaluation ${revalDate}`,
            sortOrder:      2,
          },
        ]);

        // Update the bank account's current balance
        await tx.update(bankAccounts)
          .set({ currentBalanceHalalas: sql`${bankAccounts.currentBalanceHalalas} + ${adj.gainLossSar}` })
          .where(and(eq(bankAccounts.id, adj.accountId), eq(bankAccounts.agencyId, agencyId)));
        ids.push(entryId);
      }
      return ids;
    });

    await logAudit({
      agencyId, userId: uid, action: 'create', resource: 'fx_revaluation',
      resourceId: revalDate,
      after: { revaluationDate: revalDate, adjustmentCount: adjustments.length, rateEvidence, rateDatesAcknowledged: body.acknowledgeRateDates === true },
    });

    return NextResponse.json({
      success:         true,
      revaluationDate: revalDate,
      adjustments, rateEvidence, rateReviewRequired,
      journalEntryIds: createdEntries,
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'fx_revaluation_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
