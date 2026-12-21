import { allocateReversal } from './reversal-allocation';
import type { ReversalHistory } from './recognition-reversal';
import { BusinessError } from './api-auth';
import { GL } from './gl-accounts';
import type { OriginalJournalLine } from './refund-journal';

export interface CreditNoteJournalInput {
  history?: ReversalHistory;
  originalLines: OriginalJournalLine[];
  originalTotalHalalas: number;
  originalPaidHalalas: number;
  originalCreditedHalalas?: number;
  creditNoteTotalHalalas: number;
  creditNoteVatHalalas?: number;
}

export interface CreditNoteJournalLine {
  code: string;
  ar: string;
  en: string;
  dr: number;
  cr: number;
}

function row(
  source: OriginalJournalLine,
  debitHalalas: number,
  creditHalalas: number,
): CreditNoteJournalLine {
  return {
    code: source.accountCode,
    ar: source.accountNameAr ?? '',
    en: source.accountNameEn ?? source.accountNameAr ?? '',
    dr: debitHalalas,
    cr: creditHalalas,
  };
}

/** Reverse an original invoice journal pro-rata and preserve its account mix. */
export function buildCreditNoteJournalLines(input: CreditNoteJournalInput): CreditNoteJournalLine[] {
  const {
    originalLines, originalTotalHalalas, originalPaidHalalas,
    creditNoteTotalHalalas, originalCreditedHalalas = 0,
  } = input;
  if (!Number.isInteger(originalTotalHalalas) || originalTotalHalalas <= 0) {
    throw new BusinessError('إجمالي الفاتورة الأصلية غير صالح', 422);
  }
  if (!Number.isInteger(creditNoteTotalHalalas) || creditNoteTotalHalalas <= 0
      || creditNoteTotalHalalas > originalTotalHalalas) {
    throw new BusinessError('إجمالي الإشعار الدائن غير صالح', 422);
  }

  const lines = allocateReversal(originalLines, originalTotalHalalas, creditNoteTotalHalalas, input.history)
    .map(source => row(source, source.creditHalalas, source.debitHalalas));

  if (!Number.isInteger(originalPaidHalalas) || originalPaidHalalas < 0
      || !Number.isInteger(originalCreditedHalalas) || originalCreditedHalalas < 0) {
    throw new BusinessError('أرصدة الفاتورة الأصلية غير صالحة', 422);
  }

  // A credit note first reduces the genuinely open receivable. Only the amount
  // above that balance becomes a refundable customer deposit. A proportional
  // split is incorrect: it can leave AR open while creating a deposit for the
  // same customer and makes the subledger disagree with the GL.
  const openReceivable = Math.max(
    0,
    originalTotalHalalas - originalPaidHalalas - originalCreditedHalalas,
  );
  const receivablePortion = Math.min(creditNoteTotalHalalas, openReceivable);
  const depositsPortion = creditNoteTotalHalalas - receivablePortion;
  if (receivablePortion > 0) lines.push({ ...GL.receivable, dr: 0, cr: receivablePortion });
  if (depositsPortion > 0) lines.push({ ...GL.customerDeposits, dr: 0, cr: depositsPortion });

  if (input.creditNoteVatHalalas !== undefined) {
    const reversedVat = lines
      .filter((line) => line.code === GL.vatPayable.code)
      .reduce((sum, line) => sum + line.dr - line.cr, 0);
    if (reversedVat !== input.creditNoteVatHalalas) {
      throw new BusinessError('ضريبة الإشعار الدائن لا تطابق النسبة الضريبية للفاتورة الأصلية', 422);
    }
  }

  const debit = lines.reduce((sum, line) => sum + line.dr, 0);
  const credit = lines.reduce((sum, line) => sum + line.cr, 0);
  if (debit !== credit) throw new BusinessError('قيد الإشعار الدائن غير متوازن', 422);
  return lines;
}
