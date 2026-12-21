import { BusinessError } from './api-auth';
import { GL } from './gl-accounts';
import type { ReversalHistory } from './recognition-reversal';
import type { OriginalJournalLine } from './refund-journal';

function mismatch(): never {
  throw new BusinessError('لا تتطابق أرصدة العكس مع القيد الأصلي. يلزم التحقق المحاسبي.', 409);
}

// Integer half-up rounding without an unsafe Number multiplication.
export function reversalShare(amount: number, cancelled: number, total: number): number {
  if (![amount, cancelled, total].every(Number.isSafeInteger) ||
      total <= 0 || cancelled < 0 || cancelled > total || amount < 0) mismatch();
  return Number((BigInt(amount) * BigInt(cancelled) + BigInt(total) / 2n) / BigInt(total));
}

export function vatShare(amount: number, current: number, total: number, history?: ReversalHistory) {
  const before = history?.cancelled ?? 0;
  const prior = history?.reversed.get(GL.vatPayable.code) ?? 0;
  const portion = reversalShare(amount, before + current, total) - prior;
  if (!Number.isSafeInteger(prior) || prior < 0 || portion < 0 || portion > current) mismatch();
  return portion;
}

// Group repeated GL codes (including agent and principal AP). The new reversal
// is the cumulative target less postings already made. At full cancellation the
// target is the exact original amount, including any prior rounding adjustment.
export function allocateReversal(
  lines: OriginalJournalLine[], total: number, current: number, history?: ReversalHistory,
): OriginalJournalLine[] {
  const before = history?.cancelled ?? 0;
  const end = before + current;
  const accounts = new Map<string, OriginalJournalLine>();
  for (const line of lines) {
    const { accountCode: code, creditHalalas: cr, debitHalalas: dr } = line;
    if (code === GL.receivable.code || code === GL.customerDeposits.code) continue;
    if (![cr, dr].every(n => Number.isSafeInteger(n) && n >= 0)) mismatch();
    const account = accounts.get(code) ?? { ...line, creditHalalas: 0, debitHalalas: 0 };
    account.creditHalalas += cr;
    account.debitHalalas += dr;
    if (account.creditHalalas && account.debitHalalas) mismatch();
    accounts.set(code, account);
  }
  const parts = [...accounts.values()].map(line => {
    const sign = line.debitHalalas ? -1 : 1;
    const amount = line.creditHalalas + line.debitHalalas;
    const prior = (history?.reversed.get(line.accountCode) ?? 0) * sign;
    const available = amount - prior;
    if (!Number.isSafeInteger(prior) || prior < 0 || available < 0) mismatch();
    const target = reversalShare(amount, end, total);
    // A preceding rounding adjustment can put a small account ahead by one.
    const share = Math.max(0, target - prior);
    return { line, sign, available, share };
  });
  let residual = current - parts.reduce((sum, p) => sum + p.sign * p.share, 0);
  if (!Number.isSafeInteger(residual) || Math.abs(residual) > 5 || (end === total && residual)) mismatch();
  // Never change tax, cash or the customer split. Prefer a revenue line and
  // stay within what the invoice actually has left in each account.
  const adjustable = parts.filter(p => p.sign > 0 && p.line.accountCode !== GL.vatPayable.code)
    .sort((a, b) => Number(a.line.accountCode === GL.payableSupplier.code) -
      Number(b.line.accountCode === GL.payableSupplier.code) || b.share - a.share ||
      a.line.accountCode.localeCompare(b.line.accountCode));
  for (const p of adjustable) {
    if (!residual) break;
    const delta = Math.max(-p.share, Math.min(residual, p.available - p.share));
    p.share += delta;
    residual -= delta;
  }
  if (residual) mismatch();
  return parts.filter(p => p.share).map(({ line, sign, share }) => ({
    ...line, creditHalalas: sign > 0 ? share : 0, debitHalalas: sign < 0 ? share : 0,
  }));
}

// Split each cumulative total through the same tree of original line weights.
// Each additional halala goes to exactly one child (half-up, then remainder).
// Taking endpoint differences therefore cannot reduce a previous line, even
// when many lines tie. At full cancellation each leaf equals its exact weight.
export function allocateExact(total: number, weights: number[], before = 0): number[] {
  const prefix = [0];
  for (const weight of weights) prefix.push(prefix[prefix.length - 1]! + weight);
  const capacity = prefix[weights.length]!;
  if (![total, before, capacity, before + total].every(n => Number.isSafeInteger(n) && n >= 0)
      || before + total > capacity) {
    throw new BusinessError('تعذّر توزيع المبلغ على البنود', 422);
  }
  const result = weights.map(() => 0);
  function split(start: number, end: number, from: number, to: number) {
    if (from === to) return;
    if (end - start === 1) {
      result[start] = to - from;
      return;
    }
    const mid = Math.floor((start + end) / 2);
    const left = prefix[mid]! - prefix[start]!;
    const full = prefix[end]! - prefix[start]!;
    const a = reversalShare(left, from, full);
    const b = reversalShare(left, to, full);
    split(start, mid, a, b);
    split(mid, end, from - a, to - b);
  }
  split(0, weights.length, before, before + total);
  return result;
}
