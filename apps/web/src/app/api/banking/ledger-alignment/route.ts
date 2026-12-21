import { NextResponse } from 'next/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP, verifyAuth } from '@/lib/api-auth';
import type { Tx } from '@/lib/db';
import { readForAgency } from '@/lib/db-context';
import { GL } from '@/lib/gl-accounts';
import { dateInTimeZone } from '@/lib/hr-validation';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { postOnce } from '@/lib/post-once';
import { auditLog, bankAccounts, chartOfAccounts, journalEntries, journalLines } from '@/lib/schema';
import { exactAmount } from '@/lib/statement-ledger';
import { moveFunds } from '@/lib/treasury';

const controls = [GL.cash, GL.bank];
const codeOf = (account: { type: string }) => account.type === 'bank' ? GL.bank.code : GL.cash.code;

async function snapshot(tx: Tx, agencyId: string, lock = false) {
  const selectBooks = tx.select({
    id: bankAccounts.id, nameAr: bankAccounts.nameAr, nameEn: bankAccounts.nameEn, type: bankAccounts.type,
    currency: bankAccounts.currency, isActive: bankAccounts.isActive, currentBalanceHalalas: bankAccounts.currentBalanceHalalas,
  }).from(bankAccounts)
    .where(and(eq(bankAccounts.agencyId, agencyId), inArray(bankAccounts.type, ['cash', 'petty_cash', 'bank'])))
    .orderBy(bankAccounts.id);
  const accounts = await (lock ? selectBooks.for('update') : selectBooks);
  const codes = controls.map(account => account.code);
  const opening = await tx.select({ code: chartOfAccounts.code, balance: chartOfAccounts.openingBalanceHalalas })
    .from(chartOfAccounts).where(and(eq(chartOfAccounts.agencyId, agencyId), inArray(chartOfAccounts.code, codes)));
  const posted = await tx.select({
    code: journalLines.accountCode, net: sql<string>`sum(${journalLines.debitHalalas} - ${journalLines.creditHalalas})`,
  }).from(journalLines).innerJoin(journalEntries, and(eq(journalEntries.id, journalLines.entryId),
    eq(journalEntries.agencyId, agencyId), eq(journalEntries.isPosted, true)))
    .where(and(eq(journalLines.agencyId, agencyId), inArray(journalLines.accountCode, codes))).groupBy(journalLines.accountCode);
  const balances = controls.map(({ code }) => {
    const ledgerHalalas = exactAmount((opening.find(row => row.code === code)?.balance ?? 0) + exactAmount(posted.find(row => row.code === code)?.net ?? 0));
    const booksHalalas = exactAmount(accounts.filter(account => codeOf(account) === code).reduce((sum, account) => sum + account.currentBalanceHalalas, 0));
    return { code, ledgerHalalas, booksHalalas, differenceHalalas: exactAmount(ledgerHalalas - booksHalalas) };
  });
  return { balances, accounts };
}

export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    return NextResponse.json(await readForAgency(agencyId, tx => snapshot(tx, agencyId)));
  } catch (err) {
    return handleApiError(err, 'treasury_alignment_preview_failed');
  }
}

export async function POST(request: Request) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as {
      action: 'align' | 'fund'; accountId: string; amountHalalas: number; reference: string;
      expectedDifferenceHalalas?: number; expectedBalanceHalalas?: number; idempotencyKey?: string;
    };
    const reference = typeof body.reference === 'string' ? body.reference.trim() : '';
    if (!['align', 'fund'].includes(body.action) || typeof body.accountId !== 'string'
      || !Number.isSafeInteger(body.amountHalalas) || body.amountHalalas < 0 || reference.length < 4 || reference.length > 200) {
      throw new BusinessError('حدد الحساب وأدخل المبلغ ومرجع كشف البنك أو محضر الجرد');
    }
    const date = dateInTimeZone();
    const { result, replayed } = await postOnce(agencyId, body.action === 'align' ? 'treasuryAlignment' : 'ownerFunding', body, async tx => {
      await assertPeriodOpen(agencyId, date, tx);
      const { accounts, balances } = await snapshot(tx, agencyId, true);
      const [book] = await tx.select().from(bankAccounts)
        .where(and(eq(bankAccounts.agencyId, agencyId), eq(bankAccounts.id, body.accountId)));
      if (!book || !accounts.some(account => account.id === book.id)) throw new BusinessError('حساب الخزينة غير موجود', 404);
      const control = balances.find(row => row.code === codeOf(book))!;
      const id = crypto.randomUUID();
      let entryNumber: string | null = null;
      let delta = body.amountHalalas;
      if (body.action === 'align') {
        if (body.expectedDifferenceHalalas !== control.differenceHalalas || body.expectedBalanceHalalas !== book.currentBalanceHalalas) {
          throw new BusinessError('تغيرت الأرصدة. حدّث المطابقة وراجع كشف الحساب', 409);
        }
        // For allocation the input is the confirmed balance of this individual book.
        delta -= book.currentBalanceHalalas;
        if (delta === 0 || Math.sign(delta) !== Math.sign(control.differenceHalalas) || Math.abs(delta) > Math.abs(control.differenceHalalas)) {
          throw new BusinessError('التسوية يجب أن تخفض فرق حساب الأستاذ وبحد أقصى قيمة الفرق', 422);
        }
        await moveFunds(tx, book, delta, date, 'ledger_allocation', id, 'إسناد رصيد مثبت بالأستاذ إلى دفتر الخزينة', reference);
      } else {
        const [prior] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(and(
          eq(journalEntries.agencyId, agencyId), eq(journalEntries.source, 'owner_funding'), eq(journalEntries.reference, reference),
        ));
        if (prior) throw new BusinessError('مرجع التمويل مسجل مسبقًا', 409);
        const [capital] = await tx.select({ id: chartOfAccounts.id }).from(chartOfAccounts).where(and(
          eq(chartOfAccounts.agencyId, agencyId), eq(chartOfAccounts.code, GL.ownerCapital.code),
          eq(chartOfAccounts.type, 'equity'), eq(chartOfAccounts.isActive, true), eq(chartOfAccounts.allowDirectEntry, true),
        ));
        if (!capital) throw new BusinessError('حساب رأس مال المالك غير متاح للترحيل', 422);
        await moveFunds(tx, book, delta, date, 'owner_funding', id, 'تمويل مثبت من المالك', reference);
        entryNumber = await getNextJournalNumber(agencyId, Number(date.slice(0, 4)), tx);
        await tx.insert(journalEntries).values({
          id, agencyId, entryNumber, source: 'owner_funding', sourceId: id, reference, date,
          descriptionAr: 'إثبات تمويل من المالك', createdBy: uid, isPosted: true, totalDebitHalalas: delta, totalCreditHalalas: delta,
        });
        const debit = controls.find(account => account.code === control.code)!;
        await tx.insert(journalLines).values([debit, GL.ownerCapital].map((account, index) => ({
          id: crypto.randomUUID(), agencyId, entryId: id, accountCode: account.code, accountNameAr: account.ar,
          accountNameEn: account.en, debitHalalas: index ? 0 : delta, creditHalalas: index ? delta : 0, sortOrder: index + 1,
        })));
      }
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, resource: 'bank_account', resourceId: book.id,
        action: body.action === 'align' ? 'allocate_ledger_balance' : 'record_owner_funding',
        before: { controlCode: control.code, ledgerHalalas: control.ledgerHalalas, bookHalalas: book.currentBalanceHalalas },
        after: { reference, amountHalalas: delta, balanceHalalas: book.currentBalanceHalalas + delta, entryNumber },
      });
      return { id, entryNumber, movementHalalas: delta, balanceHalalas: book.currentBalanceHalalas + delta };
    });
    return NextResponse.json({ ...result, replayed });
  } catch (err) {
    return handleApiError(err, 'treasury_alignment_failed');
  }
}
