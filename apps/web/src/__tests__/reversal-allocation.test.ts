import { describe, expect, it } from 'vitest';
import { allocateReversal, reversalShare, vatShare } from '@/lib/reversal-allocation';
import { buildCreditNoteJournalLines } from '@/lib/credit-note-journal';
import { buildRefundJournalLines } from '@/lib/refund-journal';
import type { ReversalHistory } from '@/lib/recognition-reversal';

const line = (accountCode: string, creditHalalas: number, debitHalalas = 0) =>
  ({ accountCode, creditHalalas, debitHalalas, accountNameAr: accountCode, accountNameEn: null });
const mixed = [line('1120', 0, 15000), line('2000', 8000), line('4000', 2000), line('3201', 5000)];
function apply(history: ReversalHistory, rows: { code: string; dr: number; cr: number }[], value: number) {
  expect(rows.every(l => l.dr >= 0 && l.cr >= 0)).toBe(true);
  expect(rows.reduce((n, l) => n + l.dr - l.cr, 0)).toBe(0);
  for (const row of rows) {
    history.reversed.set(row.code, (history.reversed.get(row.code) ?? 0) + row.dr - row.cr);
  }
  history.cancelled += value;
}

describe('cumulative GL allocation in integer halalas', () => {
  it('uses the actual first two postings, even if they used the older rounding rule', () => {
    const history = { cancelled: 10000, reversed: new Map([['2000',5332],['4000',1334],['3201',3334]]) };
    const lines = buildCreditNoteJournalLines({ history, originalLines: mixed, originalTotalHalalas: 15000,
      originalPaidHalalas: 0, originalCreditedHalalas: 10000, creditNoteTotalHalalas: 5000 });
    apply(history, lines, 5000);
    expect(['2000','4000','3201'].map(code => history.reversed.get(code))).toEqual([8000,2000,5000]);
  });

  it('uses identical gross VAT shares in documents and postings, including one-halalas', () => {
    const history: ReversalHistory = { cancelled: 0, reversed: new Map() };
    const originalLines = [line('1120',0,115), line('4100',100), line('2200',15)];
    const tax = [];
    for (const value of [4,4,107]) {
      const rows = buildRefundJournalLines({ originalLines, history, originalTotalHalalas: 115,
        originalVatHalalas: 15, paidHalalas: 115, refundAmountHalalas: value,
        cancellationFeeHalalas: 0, isEInvoice: true });
      tax.push(rows.find(l => l.code === '2200')?.dr ?? 0);
      apply(history, rows, value);
    }
    expect(tax).toEqual([1,0,14]);
    expect(history.reversed.get('4100')).toBe(100);
    expect(history.reversed.get('1110')).toBe(-115);
  });

  it('preserves the supplier and cost split across repeated small mixed adjustments', () => {
    const source = [...mixed, line('5000',0,2111), line('2000',2111)];
    for (const part of [1,2,3,7,13,50,333,1251,5000]) {
      const history: ReversalHistory = { cancelled: 0, reversed: new Map() };
      for (let n=0; n<9 && history.cancelled<15000; n++) {
        const amount = n===8 ? 15000-history.cancelled : Math.min(part,15000-history.cancelled);
        const lines = buildCreditNoteJournalLines({ history, originalLines: source,
          originalTotalHalalas:15000, originalPaidHalalas:0,
          originalCreditedHalalas:history.cancelled, creditNoteTotalHalalas:amount });
        apply(history,lines,amount);
      }
      expect(['2000','4000','3201','5000','1120'].map(code => history.reversed.get(code)))
        .toEqual([10111,2000,5000,-2111,-15000]);
    }
  });

  it('rounds half up even near the safe integer boundary', () => {
    expect(reversalShare(Number.MAX_SAFE_INTEGER,1,2)).toBe(4503599627370496);
    expect(() => reversalShare(Number.MAX_SAFE_INTEGER+1,1,2)).toThrow();
    expect(() => vatShare(15,10,115,{cancelled:0,reversed:new Map([['2200',3]])})).toThrow();
  });

  it('rejects an already over-reversed component even when the grand total balances', () => {
    expect(() => allocateReversal(mixed,15000,1000,{cancelled:14000,
      reversed:new Map([['2000',8001],['4000',1999],['3201',4000]])})).toThrow();
  });
});
