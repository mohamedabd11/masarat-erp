import { and, eq, inArray } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import type { Tx } from './db';
import { bankAccounts, bankTransactions, journalEntries, journalLines, type BankAccount } from './schema';
import { GL } from './gl-accounts';
import { getNextJournalNumber } from './invoice-counter';
import { assertPeriodOpen } from './period-lock';
import { postOnce } from './post-once';

const cashTypes = ['cash', 'petty_cash'];
function validate(row: BankAccount) {
  if (!row.isActive || row.currency !== 'SAR' || !['bank', ...cashTypes].includes(row.type)) {
    throw new BusinessError('اختر حسابًا نشطًا بالريال السعودي', 422);
  }
}

// Lock before allocating document numbers. Older agencies without a book of
// this kind keep ledger-only posting. Never guess between multiple accounts.
export async function treasuryAccount(tx: Tx, agencyId: string, method: string, id?: unknown) {
  if (id != null && (typeof id !== 'string' || !id.trim())) throw new BusinessError('معرّف الحساب غير صالح');
  if (method === 'card' || method === 'online') {
    if (id != null) throw new BusinessError('تُسجل البطاقة في حساب التسوية فقط', 422);
    return null;
  }
  const types = method === 'cash' ? cashTypes : ['bank'];
  const rows = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.agencyId, agencyId),
    typeof id === 'string' ? eq(bankAccounts.id, id) : inArray(bankAccounts.type, types)))
    .orderBy(bankAccounts.id).for('update');
  if (!rows.length && id == null) return null;
  if (!rows.length) throw new BusinessError('الحساب غير موجود', 404);
  const eligible = rows.filter(r => r.isActive && r.currency === 'SAR' && types.includes(r.type));
  if (eligible.length !== 1) throw new BusinessError('حدد حسابًا واحدًا نشطًا بالريال يطابق طريقة الدفع', 422);
  return eligible[0]!;
}

type Source = 'salary_payment' | 'salary_advance' | 'advance_repayment' | 'termination_payment' | 'manual_journal'
  | 'receipt' | 'supplier_payment' | 'payment' | 'refund' | 'cheque' | 'transfer' | 'reversal'
  | 'ledger_allocation' | 'owner_funding';
export async function moveFunds(tx: Tx, account: BankAccount | null, delta: number, date: string,
  sourceType: Source, sourceId: string, description: string, reference?: string) {
  if (!account) return;
  validate(account);
  const next = account.currentBalanceHalalas + delta;
  if (!Number.isSafeInteger(delta) || !delta || !Number.isSafeInteger(next)) throw new BusinessError('المبلغ أو الرصيد غير صالح');
  const type = sourceType === 'transfer' ? (delta > 0 ? 'transfer_in' : 'transfer_out')
    : (delta > 0 ? 'payment_received' : 'payment_sent');
  // An existing deficit may be reduced by deposits, never increased by spending.
  if (delta < 0 && next < 0) throw new BusinessError('الرصيد المتاح لا يكفي للصرف', 422);
  await tx.insert(bankTransactions).values({
    id: crypto.randomUUID(), agencyId: account.agencyId, bankAccountId: account.id,
    amountHalalas: Math.abs(delta), balanceAfterHalalas: next, date, type,
    sourceType, sourceId, description, reference,
  });
  await tx.update(bankAccounts).set({ currentBalanceHalalas: next, updatedAt: new Date() })
    .where(and(eq(bankAccounts.agencyId, account.agencyId), eq(bankAccounts.id, account.id)));
}

// Reverse only a recorded movement. A historic GL-only voucher never funded
// a bank account. Guessing one at reversal would create a phantom movement.
export async function reverseFunds(tx: Tx, agencyId: string, source: 'receipt'|'supplier_payment'|'cheque',
  originalId: string, reversalId: string, date: string, expected: number, requiredAccountId?: string) {
  const rows = await tx.select().from(bankTransactions).where(and(eq(bankTransactions.agencyId, agencyId),
    eq(bankTransactions.sourceType, source), eq(bankTransactions.sourceId, originalId)));
  const original = rows[0];
  if (requiredAccountId && original?.bankAccountId !== requiredAccountId) {
    throw new BusinessError('حركة الشيك الأصلية مفقودة أو لا تطابق حسابه', 409);
  }
  if (!original) return;
  if (rows.length !== 1 || original.amountHalalas !== Math.abs(expected) ||
      original.type !== (expected > 0 ? 'payment_received' : 'payment_sent')) {
    throw new BusinessError('حركة الحساب الأصلية تحتاج مراجعة', 409);
  }
  const [account] = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.agencyId, agencyId),
    eq(bankAccounts.id, original.bankAccountId))).for('update');
  if (!account) throw new BusinessError('الحساب الأصلي غير موجود', 409);
  await moveFunds(tx, account, -expected, date, 'reversal', reversalId, 'عكس ' + (original.description ?? source), originalId);
}

type ManualLine = {
  accountCode: string; bankAccountId?: string; debitHalalas: number; creditHalalas: number;
};

// Lock the books in the same order as transfers. Repeated lines on one book
// are read after the prior update so balanceAfter always reflects that line.
export async function postJournalFunds(tx: Tx, agencyId: string, id: string, date: string, lines: ManualLine[]) {
  const treasuryLines = lines.filter(line => {
    const tracked = line.accountCode === GL.bank.code || line.accountCode === GL.cash.code;
    if (!tracked && line.bankAccountId != null) throw new BusinessError('لا يمكن ربط هذا السطر بحساب خزينة', 422);
    return tracked;
  });
  if (!treasuryLines.length) return;
  await tx.select({ id: bankAccounts.id }).from(bankAccounts)
    .where(eq(bankAccounts.agencyId, agencyId)).orderBy(bankAccounts.id).for('update');
  for (const line of treasuryLines) {
    const method = line.accountCode === GL.bank.code ? 'bank_transfer' : 'cash';
    const book = await treasuryAccount(tx, agencyId, method, line.bankAccountId);
    await moveFunds(tx, book, line.debitHalalas - line.creditHalalas, date, 'manual_journal', id, 'قيد يدوي');
  }
}

type Transfer = {
  bankAccountId: string; toBankAccountId?: string; amountHalalas?: number;
  date: string; description?: string; idempotencyKey?: string;
};
export async function transferFunds(agencyId: string, uid: string, body: Transfer) {
  const {bankAccountId: from, toBankAccountId: to, amountHalalas: amount, date} = body;
  if (typeof from !== 'string' || typeof to !== 'string' || !from || !to || from === to ||
      !amount || !Number.isSafeInteger(amount) || amount < 0) throw new BusinessError('بيانات التحويل غير صالحة');
  return postOnce(agencyId, 'treasuryTransfer', body, async tx => {
    await assertPeriodOpen(agencyId, date, tx);
    const rows = await tx.select().from(bankAccounts).where(and(eq(bankAccounts.agencyId, agencyId),
      inArray(bankAccounts.id, [from,to]))).orderBy(bankAccounts.id).for('update');
    const sender = rows.find(r => r.id === from), receiver = rows.find(r => r.id === to);
    if (!sender || !receiver) throw new BusinessError('حساب التحويل غير موجود', 404);
    validate(sender);
    validate(receiver);
    if (amount > sender.currentBalanceHalalas) throw new BusinessError('رصيد التحويل غير كافٍ', 422);
    const transferId = crypto.randomUUID();
    const ref = 'TRF-' + transferId;
    const description = body.description?.trim() || 'تحويل داخلي';
    await moveFunds(tx, sender, -amount, date, 'transfer', transferId, description, ref);
    await moveFunds(tx, receiver, amount, date, 'transfer', transferId, description, ref);
    const entryNumber = await getNextJournalNumber(agencyId, Number(date.slice(0,4)), tx);
    await tx.insert(journalEntries).values({
      id: transferId, entryNumber, agencyId, date, descriptionAr: description, reference: ref,
      source: 'transfer', sourceId: transferId, isPosted: true, createdBy: uid,
      totalDebitHalalas: amount, totalCreditHalalas: amount,
    });
    await tx.insert(journalLines).values([receiver,sender].map((row,i) => {
      const ac = row.type === 'bank' ? GL.bank : GL.cash;
      return { id: crypto.randomUUID(), agencyId, entryId: transferId, accountCode: ac.code,
        accountNameAr: ac.ar, accountNameEn: ac.en, description: row.nameAr, sortOrder: i+1,
        debitHalalas: i === 0 ? amount : 0, creditHalalas: i === 1 ? amount : 0 };
    }));
    return {transferId, reference:ref};
  });
}
