import { transferFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bankAccounts, bankTransactions, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, BusinessError, ApiAuthError, assertRole, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { GL } from '@/lib/gl-accounts';
import { lookupFxRate, fxToHalalas } from '@/lib/fx';

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as {
      bankAccountId:       string;
      toBankAccountId?:    string;
      idempotencyKey?:     string;
      type:                string;    // 'deposit' | 'withdrawal'
      amountHalalas?:      number;    // SAR amount (SAR accounts)
      // Foreign-currency input (FX accounts): amount in the account currency's
      // minor units + optional rate (×10000, else looked up as of `date`).
      fxAmountMinor?:      number;
      fxRate?:             number;
      description?:        string;
      reference?:          string;
      date:                string;
      // Optional: override the counter GL account.
      // Deposit default  → 9001 (حساب تعليق - إيرادات غير مصنفة)
      // Withdrawal default → 5400 (مصاريف تشغيلية)
      counterAccountCode?: string;
      counterAccountAr?:   string;
      counterAccountEn?:   string;
    };
    if (!body.bankAccountId || !body.type || !body.date || (!body.amountHalalas && !body.fxAmountMinor)) {
      return NextResponse.json({ error: 'بيانات ناقصة' }, { status: 400 });
    }
    if (body.type === 'transfer') {
      const { result, replayed } = await transferFunds(agencyId, uid, body);
      return NextResponse.json({success:true, ...result, replayed});
    }
    if (!['deposit','withdrawal'].includes(body.type)) throw new BusinessError('نوع حركة غير صالح', 400);
    await db.transaction(async tx => {
      await assertPeriodOpen(agencyId, body.date, tx);
      const [account] = await tx.select().from(bankAccounts)
        .where(and(eq(bankAccounts.id, body.bankAccountId), eq(bankAccounts.agencyId, agencyId))).for('update');
      if (!account) throw new BusinessError('حساب غير موجود', 404);
      if (!account.isActive) throw new BusinessError('الحساب غير نشط', 422);

      // Resolve the SAR amount that drives the GL + balance. For FX-tracked accounts
      // the caller supplies the amount in the account currency; we convert at the
      // transaction rate and also advance the foreign-currency balance.
      const accountIsFx = !!account.currency && account.currency !== 'SAR' && account.fxBalanceMinor != null;
      let amountHalalas:     number;          // SAR equivalent
      let txCurrency:        string | null = null;
      let txFxAmountMinor:   number | null = null;
      let txFxRate:          number | null = null;
      let newFxBalanceMinor: number | null = account.fxBalanceMinor;

      if (accountIsFx !== (body.fxAmountMinor != null)) {
        throw new BusinessError('المبلغ لا يطابق عملة الحساب', 400);
      }
      if (accountIsFx && body.fxAmountMinor != null) {
        const fxMinor = body.fxAmountMinor;
        if (!Number.isSafeInteger(fxMinor) || fxMinor <= 0) {
          throw new BusinessError('مبلغ العملة الأجنبية غير صالح', 400);
        }
        let rate = body.fxRate ?? null;
        if (rate == null) {
          const r = await lookupFxRate(agencyId, account.currency!, 'SAR', body.date, tx);
          rate = r?.storedRate ?? null;
        }
        if (rate == null || !Number.isSafeInteger(rate) || rate <= 0) {
          throw new BusinessError(`سعر الصرف مطلوب لحركة بعملة ${account.currency} — أضف سعر صرف أو مرّر fxRate`, 400);
        }
        if (!Number.isSafeInteger(fxMinor * rate) || rate > 2147483647) throw new BusinessError('قيمة الصرف خارج النطاق');
        amountHalalas     = fxToHalalas(fxMinor, rate);
        txCurrency        = account.currency;
        txFxAmountMinor   = fxMinor;
        txFxRate          = rate;
        newFxBalanceMinor = (account.fxBalanceMinor ?? 0) + (body.type === 'withdrawal' ? -fxMinor : fxMinor);
      } else {
        amountHalalas = body.amountHalalas ?? 0;
        if (!Number.isSafeInteger(amountHalalas) || amountHalalas <= 0) {
          throw new BusinessError('المبلغ غير صالح', 400);
        }
      }

      const delta      = body.type === 'withdrawal' ? -amountHalalas : amountHalalas;
      const newBalance = account.currentBalanceHalalas + delta;
      if (!Number.isSafeInteger(newBalance) || !Number.isSafeInteger(amountHalalas) || amountHalalas <= 0 ||
          (accountIsFx && !Number.isSafeInteger(newFxBalanceMinor))) throw new BusinessError('الرصيد خارج النطاق');
      if (delta < 0 && (newBalance < 0 || (accountIsFx && newFxBalanceMinor! < 0))) {
        throw new BusinessError('الرصيد المتاح لا يكفي للسحب', 422);
      }
      const isDeposit  = delta > 0;

      // GL codes — map account type to GL code
      const acType = account.type;
      const bankGl     = (acType === 'cash' || acType === 'petty_cash') ? GL.cash : GL.bank;
      const bankGlCode = bankGl.code;
      const bankGlAr   = bankGl.ar;
      const bankGlEn   = bankGl.en;

      if (body.counterAccountCode != null && (typeof body.counterAccountCode !== 'string' ||
          !body.counterAccountCode.trim() || body.counterAccountCode.trim() === GL.cash.code ||
          body.counterAccountCode.trim() === GL.bank.code)) {
        throw new BusinessError('الحساب المقابل غير صالح', 400);
      }
      const txId  = crypto.randomUUID();
      await tx.insert(bankTransactions).values({
        id: txId, agencyId, bankAccountId: body.bankAccountId, type: body.type,
        amountHalalas, balanceAfterHalalas: newBalance,
        currency: txCurrency, fxAmountMinor: txFxAmountMinor, fxRate: txFxRate,
        description: body.description ?? null, reference: body.reference ?? null,
        date: body.date,
      });
      await tx.update(bankAccounts)
        .set({
          currentBalanceHalalas: newBalance,
          ...(accountIsFx ? { fxBalanceMinor: newFxBalanceMinor } : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(bankAccounts.id, body.bankAccountId), eq(bankAccounts.agencyId, agencyId)));

      // Post GL entry for manual deposit / withdrawal
      const year = Number(body.date.slice(0, 4));
      const jeId  = crypto.randomUUID();
      const jeNum = await getNextJournalNumber(agencyId, year, tx);

      await tx.insert(journalEntries).values({
        id:                  jeId,
        agencyId,
        entryNumber:         jeNum,
        date:                body.date,
        descriptionAr:       body.description ?? `${isDeposit ? 'إيداع' : 'سحب'} — ${account.nameAr}`,
        source:              'manual',
        sourceId:            txId,
        isPosted:            true,
        totalDebitHalalas:   amountHalalas,
        totalCreditHalalas:  amountHalalas,
        createdBy:           uid,
      });

      // Counter-account: use caller-supplied code or a safe default.
      // Deposits  → default 9001 (Suspense - Unclassified Receipts)   NOT Retained Earnings
      // Withdrawals → default 5400 (Operating Expenses)
      const counterDefault = isDeposit ? GL.suspenseIncome : GL.operatingExpenses;
      const counterCode = body.counterAccountCode?.trim() ?? counterDefault.code;
      const counterAr   = body.counterAccountAr   ?? counterDefault.ar;
      const counterEn   = body.counterAccountEn   ?? counterDefault.en;

      if (isDeposit) {
        // Deposit: Dr Bank/Cash, Cr counter account
        await tx.insert(journalLines).values([
          { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: bankGlCode,  accountNameAr: bankGlAr,   accountNameEn: bankGlEn,   debitHalalas: amountHalalas, creditHalalas: 0,             sortOrder: 1 },
          { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: counterCode, accountNameAr: counterAr, accountNameEn: counterEn, debitHalalas: 0,             creditHalalas: amountHalalas, sortOrder: 2 },
        ]);
      } else {
        // Withdrawal: Dr counter account, Cr Bank/Cash
        await tx.insert(journalLines).values([
          { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: counterCode, accountNameAr: counterAr,   accountNameEn: counterEn,   debitHalalas: amountHalalas, creditHalalas: 0,             sortOrder: 1 },
          { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: bankGlCode,  accountNameAr: bankGlAr,    accountNameEn: bankGlEn,    debitHalalas: 0,             creditHalalas: amountHalalas, sortOrder: 2 },
        ]);
      }
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof BusinessError || err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'bank_transaction_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
