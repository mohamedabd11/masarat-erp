/**
 * POST /api/banking/reconcile
 *
 * Reconciles a bank account for a given statement period.
 *
 * Workflow:
 *   1. User fetches unreconciled transactions for the account (GET with query params).
 *   2. User ticks off which transactions appear on the bank statement.
 *   3. User submits the list with the statement closing balance.
 *   4. This endpoint marks the transactions reconciled and records the statement
 *      balance on the account for future discrepancy detection.
 *
 * GET  /api/banking/reconcile?accountId=&from=&to=
 *   → returns unreconciled + recently-reconciled transactions for the period
 *
 * POST /api/banking/reconcile
 *   body: { bankAccountId, statementDate, statementBalanceHalalas, transactionIds[] }
 *   → marks transactions reconciled, updates account.reconciledBalance
 */
import { NextResponse } from 'next/server';
import { eq, and, inArray, gte, lte, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { auditLog, bankAccounts, bankTransactions, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { isStrictIsoDate } from '@/lib/report-dates';
import { GL } from '@/lib/gl-accounts';

// ─── GET: list transactions eligible for reconciliation ──────────────────────

export async function GET(request: Request) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const { searchParams } = new URL(request.url);
    const accountId = searchParams.get('accountId');
    const from      = searchParams.get('from');  // YYYY-MM-DD
    const to        = searchParams.get('to');    // YYYY-MM-DD

    if (!accountId) {
      return NextResponse.json({ error: 'accountId مطلوب' }, { status: 400 });
    }

    if ((from && !isStrictIsoDate(from)) || (to && !isStrictIsoDate(to)) || (from && to && from > to)) {
      return NextResponse.json({ error: 'فترة غير صالحة' }, { status: 400 });
    }
    // Verify account belongs to agency
    const [account] = await db.select().from(bankAccounts)
      .where(and(eq(bankAccounts.id, accountId), eq(bankAccounts.agencyId, agencyId)));
    if (!account) return NextResponse.json({ error: 'الحساب غير موجود' }, { status: 404 });

    // Build date filter
    const conditions = [
      eq(bankTransactions.bankAccountId, accountId),
      eq(bankTransactions.agencyId, agencyId),
    ];
    if (from) conditions.push(gte(bankTransactions.date, from));
    if (to)   conditions.push(lte(bankTransactions.date, to));

    const txs = await db.select().from(bankTransactions)
      .where(and(...conditions))
      .orderBy(bankTransactions.date);

    const unreconciledSum = txs
      .filter(t => !t.isReconciled)
      .reduce((s, t) => {
        const sign = ['deposit', 'transfer_in', 'payment_received'].includes(t.type) ? 1 : -1;
        return s + sign * t.amountHalalas;
      }, 0);

    return NextResponse.json({
      account: {
        id:                     account.id,
        nameAr:                 account.nameAr,
        currentBalanceHalalas:  account.currentBalanceHalalas,
        reconciledAt:           account.reconciledAt,
        reconciledBalanceHalalas: account.reconciledBalanceHalalas,
      },
      transactions: txs,
      unreconciledSum,
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

// ─── POST: submit reconciliation ─────────────────────────────────────────────

interface ReconcileBody {
  bankAccountId:            string;
  statementDate:            string;   // YYYY-MM-DD — closing date on bank statement
  statementBalanceHalalas:  number;   // closing balance as shown on the statement
  transactionIds:           string[]; // IDs the user confirmed match the statement
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const body = await request.json() as ReconcileBody;
    const { bankAccountId, statementDate, statementBalanceHalalas, transactionIds } = body;

    if (!bankAccountId || !statementDate || statementBalanceHalalas == null) {
      return NextResponse.json({ error: 'بيانات ناقصة: bankAccountId, statementDate, statementBalanceHalalas مطلوبة' }, { status: 400 });
    }
    if (!Array.isArray(transactionIds) || transactionIds.length === 0) {
      return NextResponse.json({ error: 'transactionIds يجب أن تحتوي على معرّف واحد على الأقل' }, { status: 400 });
    }

    if (!Number.isSafeInteger(statementBalanceHalalas) || new Set(transactionIds).size !== transactionIds.length ||
        transactionIds.some(id => typeof id !== 'string' || !id)) throw new BusinessError('بيانات المطابقة غير صالحة', 400);
    const result = await db.transaction(async (tx) => {
      await assertPeriodOpen(agencyId, statementDate, tx);
      const owned = and(eq(bankAccounts.id, bankAccountId), eq(bankAccounts.agencyId, agencyId));
      const [account] = await tx.select().from(bankAccounts).where(owned).for('update');
      if (!account) throw new BusinessError('الحساب البنكي غير موجود', 404);
      if (!account.isActive) throw new BusinessError('الحساب غير نشط', 422);
      if (account.currency !== 'SAR') throw new BusinessError('تحتاج مطابقة العملة الأجنبية إلى كشف بعملة الحساب', 422);
      if (account.reconciledAt) {
        const [last] = await tx.select({
          date: sql<string | null>`max(${auditLog.after}->>'statementDate')`,
        }).from(auditLog).where(and(eq(auditLog.agencyId, agencyId),
          eq(auditLog.resource, 'bank_account'), eq(auditLog.resourceId, bankAccountId),
          sql`${auditLog.after}->>'action' = 'reconcile'`));
        if (!last?.date || !isStrictIsoDate(last.date) || last.date > statementDate || account.reconciledBalanceHalalas == null) {
          throw new BusinessError('راجع تاريخ ورصيد آخر كشف قبل المطابقة', 409);
        }
      }
      const ledger = ['cash', 'petty_cash'].includes(account.type) ? GL.cash : GL.bank;
      const now = new Date();

      // Verify all transaction IDs belong to this account and agency
      const rows = await tx.select()
        .from(bankTransactions)
        .where(and(
          inArray(bankTransactions.id, transactionIds),
          eq(bankTransactions.bankAccountId, bankAccountId),
          eq(bankTransactions.agencyId, agencyId),
        )).for('update');

      const validIds = rows.map(r => r.id);
      if (validIds.length !== transactionIds.length) {
        throw new BusinessError(`${transactionIds.length - validIds.length} معرّفات حركة غير صالحة`, 400);
      }

      if (rows.some(row => row.isReconciled)) throw new BusinessError('تمت مطابقة الحركة مسبقًا', 409);
      if (rows.some(row => row.date > statementDate)) throw new BusinessError('تاريخ الحركة بعد نهاية الكشف', 422);
      // Only the prior statement (or opening) and newly cleared movements
      // affect this statement. Preserve outstanding and future activity.
      let expected = account.reconciledBalanceHalalas ?? account.openingBalanceHalalas;
      for (const row of rows) {
        const incoming = ['deposit', 'transfer_in', 'payment_received'].includes(row.type);
        if (!incoming && !['withdrawal', 'transfer_out', 'payment_sent'].includes(row.type)) {
          throw new BusinessError('اتجاه الحركة غير محدد', 422);
        }
        if (!Number.isSafeInteger(row.amountHalalas) || row.amountHalalas <= 0) throw new BusinessError('مبلغ حركة غير صالح', 422);
        expected += incoming ? row.amountHalalas : -row.amountHalalas;
        if (!Number.isSafeInteger(expected)) throw new BusinessError('الرصيد خارج النطاق', 422);
      }
      const discrepancy = expected - statementBalanceHalalas;
      const adjusted = account.currentBalanceHalalas - discrepancy;
      if (![adjusted, discrepancy].every(Number.isSafeInteger)) throw new BusinessError('الرصيد خارج النطاق', 422);
      if (discrepancy > 0 && adjusted < 0) throw new BusinessError('تؤدي التسوية إلى عجز في الحساب', 422);
      // Mark transactions as reconciled
      await tx.update(bankTransactions)
        .set({ isReconciled: true, reconciledAt: now, reconciledBy: uid })
        .where(and(inArray(bankTransactions.id, validIds), eq(bankTransactions.agencyId, agencyId),
          eq(bankTransactions.bankAccountId, bankAccountId)));

      // Update account's reconciled snapshot
      await tx.update(bankAccounts)
        .set({
          currentBalanceHalalas:    adjusted,
          reconciledAt:             now,
          reconciledBalanceHalalas: statementBalanceHalalas,
          updatedAt:                now,
        })
        .where(and(eq(bankAccounts.id, bankAccountId), eq(bankAccounts.agencyId, agencyId)));

      // If there is a discrepancy, create a journal entry to adjust the book balance
      let discrepancyEntryId: string | undefined;
      if (Math.abs(discrepancy) >= 1) {
        const absDiscrepancy = Math.abs(discrepancy);
        const isShortage     = discrepancy > 0; // book > statement → shortage/expense
        discrepancyEntryId   = crypto.randomUUID();
        const entryNumber    = await getNextJournalNumber(agencyId, Number(statementDate.slice(0, 4)), tx);

        await tx.insert(journalEntries).values({
          id:              discrepancyEntryId,
          agencyId,
          entryNumber,
          date:            statementDate,
          descriptionAr:   `فروق مطابقة بنكية — ${account.nameAr} ${statementDate}`,
          descriptionEn:   `Bank reconciliation discrepancy — ${account.nameAr} ${statementDate}`,
          reference:       `RECON-${statementDate}`,
          source:          'manual',
          sourceId:        bankAccountId,
          isPosted:        true,
          totalDebitHalalas:  absDiscrepancy,
          totalCreditHalalas: absDiscrepancy,
          createdBy:       uid,
        });

        // Shortage (book > statement): DR Bank Discrepancy Expense (5510) / CR Bank/Cash
        // Surplus  (statement > book): DR Bank/Cash / CR Bank Discrepancy Income (4510)
        await tx.insert(journalLines).values([
          {
            id:             crypto.randomUUID(),
            entryId:        discrepancyEntryId,
            agencyId,
            accountCode:    isShortage ? GL.reconcileExpense.code : ledger.code,
            accountNameAr:  isShortage ? GL.reconcileExpense.ar   : ledger.ar,
            accountNameEn:  isShortage ? GL.reconcileExpense.en   : ledger.en,
            debitHalalas:   absDiscrepancy,
            creditHalalas:  0,
            description:    `RECON ${statementDate} ${account.nameAr}`,
            sortOrder:      1,
          },
          {
            id:             crypto.randomUUID(),
            entryId:        discrepancyEntryId,
            agencyId,
            accountCode:    isShortage ? ledger.code : GL.reconcileIncome.code,
            accountNameAr:  isShortage ? ledger.ar   : GL.reconcileIncome.ar,
            accountNameEn:  isShortage ? ledger.en   : GL.reconcileIncome.en,
            debitHalalas:   0,
            creditHalalas:  absDiscrepancy,
            description:    `RECON ${statementDate} ${account.nameAr}`,
            sortOrder:      2,
          },
        ]);

        await tx.insert(bankTransactions).values({
          id: crypto.randomUUID(), agencyId, bankAccountId, type: isShortage ? 'withdrawal' : 'deposit',
          amountHalalas: absDiscrepancy, balanceAfterHalalas: adjusted, date: statementDate,
          description: 'فرق مطابقة بنكية', sourceType: 'reconciliation', sourceId: discrepancyEntryId,
          isReconciled: true, reconciledAt: now, reconciledBy: uid,
        });
      }

      // This snapshot supplies the statement date for the next match. Persist
      // it atomically with the journal instead of relying on best-effort logging.
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'update',
        resource: 'bank_account', resourceId: bankAccountId,
        after: { action: 'reconcile', statementDate, statementBalance: statementBalanceHalalas,
          reconciledCount: validIds.length, discrepancy, discrepancyEntryId },
      });
      return { reconciledCount: validIds.length, discrepancyHalalas: discrepancy, discrepancyEntryId };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'banking_reconcile_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
