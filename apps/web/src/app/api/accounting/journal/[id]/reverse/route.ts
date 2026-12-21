import { NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import { assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP, verifyAuth } from '@/lib/api-auth';
import { withAgencyContext } from '@/lib/db-context';
import { requireFeature } from '@/lib/feature-access';
import { GL } from '@/lib/gl-accounts';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { todayIsoDate } from '@/lib/report-dates';
import { auditLog, bankAccounts, bankTransactions, journalEntries, journalLines } from '@/lib/schema';
import { moveFunds } from '@/lib/treasury';

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json().catch(() => null) as { reason?: unknown } | null;
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!reason || reason.length > 500) throw new BusinessError('أدخل سبب العكس في 500 حرف أو أقل.');
    const date = todayIsoDate();

    return await withAgencyContext(agencyId, async tx => {
      await requireFeature(agencyId, 'accounting', tx);
      await assertPeriodOpen(agencyId, date, tx);
      const [original] = await tx.select().from(journalEntries)
        .where(and(eq(journalEntries.id, params.id), eq(journalEntries.agencyId, agencyId))).for('update');
      if (!original) throw new BusinessError('القيد غير موجود', 404);
      if (original.source !== 'manual' || !original.isPosted || original.date > date) {
        throw new BusinessError('يمكن عكس قيد يدوي مرحّل على تاريخ اليوم أو قبله فقط.', 422);
      }
      const [alreadyReversed] = await tx.select({ entryNumber: journalEntries.entryNumber }).from(journalEntries)
        .where(and(eq(journalEntries.agencyId, agencyId), eq(journalEntries.source, 'manual_reversal'),
          eq(journalEntries.sourceId, original.id))).limit(1);
      if (alreadyReversed) throw new BusinessError('تم عكس القيد سابقًا بالقيد ' + alreadyReversed.entryNumber, 409);

      const lines = await tx.select().from(journalLines)
        .where(and(eq(journalLines.entryId, original.id), eq(journalLines.agencyId, agencyId)));
      const debit = lines.reduce((sum, line) => sum + line.debitHalalas, 0);
      const credit = lines.reduce((sum, line) => sum + line.creditHalalas, 0);
      if (!debit || debit !== credit || debit !== original.totalDebitHalalas || credit !== original.totalCreditHalalas) {
        throw new BusinessError('القيد الأصلي يحتاج إلى مراجعة قبل العكس.', 409);
      }
      const reversalId = crypto.randomUUID();
      const movements = await tx.select().from(bankTransactions).where(and(
        eq(bankTransactions.agencyId, agencyId), eq(bankTransactions.sourceType, 'manual_journal'),
        eq(bankTransactions.sourceId, original.id),
      ));
      const accounts = movements.length ? await tx.select().from(bankAccounts).where(and(
        eq(bankAccounts.agencyId, agencyId), inArray(bankAccounts.id, [...new Set(movements.map(row => row.bankAccountId))]),
      )).orderBy(bankAccounts.id).for('update') : [];
      const mismatch = new BusinessError('حركات الخزينة الأصلية ناقصة أو غير مطابقة. راجع القيد قبل عكسه.', 409);
      const deltas = new Map<string, number>();
      const expected = new Map<string, number>();
      const actual = new Map<string, number>();
      for (const line of lines) {
        if (line.accountCode === GL.bank.code || line.accountCode === GL.cash.code) {
          for (const [side, amount] of [['payment_received', line.debitHalalas], ['payment_sent', line.creditHalalas]] as const) {
            const key = line.accountCode + side;
            if (amount) expected.set(key, (expected.get(key) ?? 0) + amount);
          }
        }
      }
      for (const movement of movements) {
        const account = accounts.find(row => row.id === movement.bankAccountId);
        if (!account || !['payment_received', 'payment_sent'].includes(movement.type)) throw mismatch;
        const key = (account.type === 'bank' ? GL.bank.code : GL.cash.code) + movement.type;
        actual.set(key, (actual.get(key) ?? 0) + movement.amountHalalas);
        const delta = movement.type === 'payment_received' ? -movement.amountHalalas : movement.amountHalalas;
        deltas.set(account.id, (deltas.get(account.id) ?? 0) + delta);
      }
      if (actual.size !== expected.size || [...expected].some(([key, total]) => actual.get(key) !== total)) throw mismatch;
      for (const account of accounts) {
        const delta = deltas.get(account.id);
        if (delta) await moveFunds(tx, account, delta, date, 'reversal', reversalId, 'عكس القيد ' + original.entryNumber);
      }

      const entryNumber = await getNextJournalNumber(agencyId, Number(date.slice(0, 4)), tx);
      await tx.insert(journalEntries).values({
        id: reversalId, agencyId, entryNumber, date, isPosted: true, source: 'manual_reversal',
        sourceId: original.id, reference: original.entryNumber, createdBy: uid,
        descriptionAr: `عكس القيد ${original.entryNumber} — ${reason}`,
        descriptionEn: `Reversal of ${original.entryNumber}`,
        totalDebitHalalas: credit, totalCreditHalalas: debit,
      });
      await tx.insert(journalLines).values(lines.map(line => ({
        ...line, id: crypto.randomUUID(), entryId: reversalId,
        debitHalalas: line.creditHalalas, creditHalalas: line.debitHalalas,
      })));
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'reverse', resource: 'journal_entry',
        resourceId: reversalId, before: { entryNumber: original.entryNumber },
        after: { entryNumber, reason, totalDebit: credit },
      });
      return NextResponse.json({ id: reversalId, entryNumber });
    });
  } catch (err) {
    return handleApiError(err, 'manual_journal_reverse_failed');
  }
}
