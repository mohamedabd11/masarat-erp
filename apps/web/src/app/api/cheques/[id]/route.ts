import { chequeVoucherId, reverseChequeVoucher } from '@/lib/cheque-allocation';
import { moveFunds, reverseFunds, treasuryAccount } from '@/lib/treasury';
import { GL } from '@/lib/gl-accounts';
import { todayIsoDate, isStrictIsoDate } from '@/lib/report-dates';
import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { cheques, journalEntries, journalLines } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ADMIN_ONLY, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as Record<string, unknown>;
    const now  = new Date();

    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(cheques)
        .where(and(eq(cheques.id, params.id), eq(cheques.agencyId, agencyId))).for('update');

      if (!existing) throw new BusinessError('الشيك غير موجود', 404);

      const linked = existing.relatedId === chequeVoucherId(existing.id);
      if (linked && ['payerName','payeeName','supplierId','customerId','invoiceId','relatedId','allocations','amountHalalas','type']
        .some(key => key in body)) throw new BusinessError('لا يمكن تغيير تخصيص الشيك بعد ترحيله', 422);
      const status = body.status;
      const returned = existing.status === 'cleared' && status === 'bounced';
      const depositing = status === 'deposited' && existing.type === 'incoming' && existing.status === 'pending';
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (returned) {
        assertRole(role, [...ROLES_ADMIN_ONLY]);
        if (!linked || !existing.bankAccountId) throw new BusinessError('راجع ربط الشيك القديم بحسابه وسنده أولاً', 409);
        if (!reason || reason.length > 250) throw new BusinessError('أدخل سبب الارتجاع في 250 حرفًا أو أقل', 422);
      }
      if (status !== undefined && !returned && !depositing && (!['pending','deposited'].includes(existing.status) ||
          !['cleared','bounced','cancelled'].some(s => s === status))) {
        throw new BusinessError('انتقال حالة الشيك غير مسموح', 422);
      }
      if (body.bankAccountId !== undefined && body.bankAccountId !== existing.bankAccountId &&
          !(status === 'cleared' && existing.type === 'incoming' && !existing.bankAccountId)) {
        throw new BusinessError('لا يمكن تغيير حساب الشيك', 422);
      }
      if (body.dueDate != null && (typeof body.dueDate !== 'string' || !isStrictIsoDate(body.dueDate) ||
          (existing.issueDate && body.dueDate < existing.issueDate))) throw new BusinessError('تاريخ استحقاق غير صالح');
      const patch: Partial<typeof cheques.$inferInsert> = {updatedAt:now};
      for (const field of ['dueDate','payerName','payeeName','notes'] as const) {
        const value = body[field];
        if (value === null || typeof value === 'string') patch[field] = value;
      }
      if (depositing) patch.status = 'deposited';
      // Deposit changes custody only. The bank balance changes on clearance.
      if (typeof status === 'string' && !depositing) {
        if (!['incoming','outgoing'].includes(existing.type)) throw new BusinessError('نوع الشيك غير صالح', 422);
        patch.status = status;
        const date = todayIsoDate(now);
        const incoming = existing.type === 'incoming', cleared = status === 'cleared';
        if (linked && !cleared) assertRole(role, [...ROLES_ADMIN_ONLY]);
        const amount = existing.amountHalalas;
        if (!Number.isSafeInteger(amount) || amount <= 0) throw new BusinessError('مبلغ الشيك غير صالح', 422);
        await assertPeriodOpen(agencyId, date, tx);
        // Issuing an outgoing cheque already credited the bank. Clearance only
        // confirms the status. Return or cancellation restores both balances.
        if (incoming || !cleared) {
          const id = crypto.randomUUID();
          const description = (cleared ? 'تحصيل شيك ' : status === 'bounced' ? 'ارتجاع شيك ' : 'إلغاء شيك ') + existing.chequeNumber + (returned ? ' — ' + reason : '');
          if (cleared) {
            const account = await treasuryAccount(tx, agencyId, 'bank_transfer', existing.bankAccountId ?? body.bankAccountId);
            patch.bankAccountId = account?.id ?? null;
            await moveFunds(tx, account, amount, date, 'cheque', existing.id, description);
          } else if (!incoming) {
            if (linked && !existing.bankAccountId) throw new BusinessError('حساب الشيك مفقود', 409);
            await reverseFunds(tx, agencyId, 'cheque', existing.id, id, date, -amount,
              linked ? existing.bankAccountId! : undefined);
          }
          const split = linked && incoming && !cleared ? await reverseChequeVoucher(tx, existing, id, date, uid) : null;
          const entryNumber = await getNextJournalNumber(agencyId, Number(date.slice(0,4)), tx);
          if (linked && !incoming && !cleared) await reverseChequeVoucher(tx, existing, id, date, uid);
          await tx.insert(journalEntries).values({
            id, agencyId, entryNumber, date, descriptionAr: description, source: 'cheque', sourceId:existing.id,
            isPosted:true, totalDebitHalalas:amount, totalCreditHalalas:amount, createdBy:uid,
          });
          const debit = incoming && !cleared ? GL.receivable : GL.bank;
          // After collection the asset is in the bank. Reversing 1125 again would make it negative.
          const credit = incoming ? (returned ? GL.bank : GL.chequesReceivable) : GL.payableSupplier;
          const debits = split ?? [{ ...debit, amount }];
          await tx.insert(journalLines).values([...debits, { ...credit, amount }].map((ac,i)=>({
            id:crypto.randomUUID(), entryId:id, agencyId, accountCode:ac.code, accountNameAr:ac.ar, accountNameEn:ac.en,
            debitHalalas:i<debits.length?ac.amount:0, creditHalalas:i===debits.length?amount:0, sortOrder:i+1,
          })));
        }
      }
      await tx.update(cheques).set(patch).where(and(eq(cheques.id,params.id),eq(cheques.agencyId,agencyId)));
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'update_cheque_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
