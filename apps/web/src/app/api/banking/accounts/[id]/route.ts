import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { bankAccounts, bankTransactions, journalEntries, cheques } from '@/lib/schema';
import { verifyAuth, assertRole, BusinessError, ApiAuthError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { logAudit } from '@/lib/audit';

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const account = await db.transaction(async tx => {
      const [row] = await tx.select().from(bankAccounts)
        .where(and(eq(bankAccounts.id, params.id), eq(bankAccounts.agencyId, agencyId))).for('update');
      if (!row) throw new BusinessError('الحساب غير موجود', 404);

      // Even an account with no movements may have a posted opening journal.
      // Only unused accounts may be removed. Preserve all financial history.
      const [movement] = await tx.select({id:bankTransactions.id}).from(bankTransactions)
        .where(and(eq(bankTransactions.bankAccountId, params.id), eq(bankTransactions.agencyId, agencyId))).limit(1);
      const [journal] = await tx.select({id:journalEntries.id}).from(journalEntries)
        .where(and(eq(journalEntries.sourceId, params.id), eq(journalEntries.agencyId, agencyId))).limit(1);
      const [cheque] = await tx.select({id:cheques.id}).from(cheques)
        .where(and(eq(cheques.bankAccountId, params.id), eq(cheques.agencyId, agencyId))).limit(1);
      if (movement || journal || cheque || row.openingBalanceHalalas || row.currentBalanceHalalas ||
          row.fxBalanceMinor || row.reconciledAt) {
        throw new BusinessError('الحساب مرتبط بحركات أو قيود مالية. يمكنك تعطيله للحفاظ على السجل', 409);
      }
      await tx.delete(bankAccounts)
        .where(and(eq(bankAccounts.id, params.id), eq(bankAccounts.agencyId, agencyId)));
      return row;
    });

    await logAudit({
      agencyId, userId: uid,
      action: 'delete',
      resource: 'bank_account',
      resourceId: params.id,
      before: { nameAr: account.nameAr, type: account.type },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message, canDeactivate: err.status === 409 }, { status: err.status });
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'delete_bank_account_failed', id: params.id, error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as { isActive: boolean };

    const [account] = await db.select().from(bankAccounts)
      .where(and(eq(bankAccounts.id, params.id), eq(bankAccounts.agencyId, agencyId)));
    if (!account) return NextResponse.json({ error: 'الحساب غير موجود' }, { status: 404 });

    await db.transaction(async (tx) => {
      await tx.update(bankAccounts)
        .set({ isActive: body.isActive } as never)
        .where(and(eq(bankAccounts.id, params.id), eq(bankAccounts.agencyId, agencyId)));
    });

    await logAudit({
      agencyId, userId: uid,
      action: 'update',
      resource: 'bank_account',
      resourceId: params.id,
      before: { isActive: account.isActive },
      after:  { isActive: body.isActive },
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
