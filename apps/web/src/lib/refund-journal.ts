import { allocateReversal } from './reversal-allocation';
import type { ReversalHistory } from './recognition-reversal';
/**
 * Refund journal builder (CRIT-10).
 *
 * Builds the balanced double-entry GL lines for a refund / cancellation by
 * READING THE ORIGINAL INVOICE'S JOURNAL LINES and reversing each one pro-rated
 * by the cancelled portion — the same approach `invoices/credit-note/route.ts`
 * uses. This replaces the old model that derived a single revenue account from
 * `booking.details.revenueModel` and reversed COGS from the stale
 * `booking.costPriceHalalas` aggregate.
 *
 * Correctly handles:
 *   1. Mixed bookings — reverses EVERY original revenue line (4000 agent fee AND
 *      4100 principal revenue), not one model-derived account.
 *   2. Cost — reverses the original COGS (Dr 5000 → Cr 5000) and AP (Cr 2000 →
 *      Dr 2000) lines pro-rated, instead of the legacy aggregate.
 *   3. Deferred revenue — if the original credited 3201 (revenue not yet
 *      recognised), the reversal debits 3201 automatically (the original simply
 *      has no 4000/4100 credit to find).
 *   4. Partial payment — splits the credit between Bank (cash actually returned)
 *      and AR 1120 (the still-open unpaid portion being voided). Cancellation-fee
 *      revenue (4200) is only recognised against retained cash.
 *
 * Pure function: no DB / IO. The route reads the original lines and calls this.
 */
import { GL } from './gl-accounts';
import { BusinessError } from './api-auth';
import { calculateRefundTax } from './refund-tax';

export interface OriginalJournalLine {
  accountCode:   string;
  accountNameAr: string | null;
  accountNameEn: string | null;
  debitHalalas:  number;
  creditHalalas: number;
}

export interface RefundJournalInput {
  history?: ReversalHistory;
  /** The original invoice's posted journal lines. Empty → legacy fallback. */
  originalLines:          OriginalJournalLine[];
  /** Original invoice total (VAT-inclusive), in halalas. */
  originalTotalHalalas:   number;
  /** Original invoice VAT, in halalas. */
  originalVatHalalas:     number;
  /** Amount already collected against the original invoice, in halalas. */
  paidHalalas:            number;
  /** Cash actually returned to the customer, in halalas. */
  refundAmountHalalas:    number;
  /** Cancellation fee retained by the agency (VAT-inclusive), in halalas. */
  cancellationFeeHalalas: number;
  /**
   * Total invoiced value being cancelled/unwound (VAT-inclusive), in halalas.
   * Defaults to `refundAmount + cancellationFee`. Pass a larger value to also
   * void the still-open (unpaid) AR for the cancelled portion.
   */
  cancelledTotalHalalas?: number;
  /** Whether the original invoice is a VAT e-invoice (drives fee VAT). */
  isEInvoice:             boolean;
  /** Statutory VAT rate captured on the booking line: 1500 = 15%. */
  vatRateBps?:            number;
  /** Used ONLY when `originalLines` is empty (legacy invoices with no journal). */
  fallback?: { revenueModel: 'agent' | 'principal'; costPriceHalalas: number };
}

export interface RefundJournalLine {
  code: string;
  ar:   string;
  en:   string;
  dr:   number;
  cr:   number;
}

/**
 * Build the balanced refund journal lines. Postcondition: Σdr === Σcr.
 * Throws BusinessError on an over-refund (negative AR void) or an imbalance that
 * exceeds the rounding tolerance.
 */
export function buildRefundJournalLines(input: RefundJournalInput): RefundJournalLine[] {
  const {
    originalLines, originalTotalHalalas, originalVatHalalas, paidHalalas,
    refundAmountHalalas, cancellationFeeHalalas, isEInvoice,
  } = input;

  const cancelledTotal = input.cancelledTotalHalalas ?? (refundAmountHalalas + cancellationFeeHalalas);

  if (!Number.isInteger(originalTotalHalalas) || originalTotalHalalas <= 0) {
    throw new BusinessError('إجمالي الفاتورة غير صالح للاسترداد', 400);
  }
  if (cancelledTotal > originalTotalHalalas) {
    throw new BusinessError('قيمة الجزء الملغى تتجاوز إجمالي الفاتورة', 400);
  }
  if (refundAmountHalalas + cancellationFeeHalalas > paidHalalas) {
    throw new BusinessError('مبلغ الاسترداد ورسوم الإلغاء يتجاوزان المبلغ المدفوع', 400);
  }

  // VAT on a retained cancellation fee is extracted using the statutory rate,
  // not the invoice-wide effective ratio. This matters for agent invoices where
  // the supplier pass-through is outside the agency's VAT base.
  const refundTax = calculateRefundTax({
    history: input.history,
    originalTotalHalalas,
    originalVatHalalas,
    cancelledTotalHalalas: cancelledTotal,
    cancellationFeeHalalas,
    isEInvoice,
    vatRateBps: input.vatRateBps ?? (isEInvoice ? 1500 : 0),
  });
  const cancelFeeNet = refundTax.cancellationFeeNetHalalas;
  const vatRev = refundTax.creditNoteVatHalalas;

  // Open (unpaid) AR being written off = cancelled value minus the cash returned
  // and the retained fee. Zero in the common case (cancel only what was paid).
  const arVoid = cancelledTotal - refundAmountHalalas - cancellationFeeHalalas;
  if (arVoid < 0) {
    throw new BusinessError('قيمة الاسترداد ورسوم الإلغاء تتجاوز قيمة الجزء الملغى من الفاتورة', 400);
  }

  // The legacy fallback has no lines. Reconstruct its original gross credits
  // once, then use the same cumulative allocation as journal-backed invoices.
  let source = originalLines;
  if (!source.length) {
    const revenue = input.fallback?.revenueModel === 'agent' ? GL.revenueAgent : GL.revenuePrincipal;
    const cost = input.fallback?.costPriceHalalas ?? 0;
    source = [
      { ...revenue, dr: 0, cr: originalTotalHalalas - originalVatHalalas },
      { ...GL.vatPayable, dr: 0, cr: originalVatHalalas },
      { ...GL.payableSupplier, dr: 0, cr: cost },
      { ...GL.costOfServices, dr: cost, cr: 0 },
    ].map(l => ({ accountCode: l.code, accountNameAr: l.ar, accountNameEn: l.en,
      debitHalalas: l.dr, creditHalalas: l.cr }));
  }
  const shares = allocateReversal(source, originalTotalHalalas, cancelledTotal, input.history);
  const grossTax = shares.find(l => l.accountCode === GL.vatPayable.code)?.creditHalalas ?? 0;
  if (grossTax !== refundTax.cancelledOriginalVatHalalas) {
    throw new BusinessError('ضريبة الاسترداد لا تطابق قيد الفاتورة الأصلي', 422);
  }
  const lines: RefundJournalLine[] = shares.filter(l => l.accountCode !== GL.vatPayable.code)
    .map(l => ({ code: l.accountCode, ar: l.accountNameAr ?? '', en: l.accountNameEn ?? '',
      dr: l.creditHalalas, cr: l.debitHalalas }));
  if (vatRev > 0) lines.push({ ...GL.vatPayable, dr: vatRev, cr: 0 });

  // Credit side: cash returned, retained fee re-recognised, and the open AR voided.
  lines.push({ ...GL.bank, dr: 0, cr: refundAmountHalalas });
  if (cancelFeeNet > 0) lines.push({ ...GL.cancellationFee, dr: 0, cr: cancelFeeNet });
  if (arVoid > 0)       lines.push({ ...GL.receivable, dr: 0, cr: arVoid });

  return assertBalanced(lines);
}

function assertBalanced(lines: RefundJournalLine[]): RefundJournalLine[] {
  const dr = lines.reduce((s, l) => s + l.dr, 0);
  const cr = lines.reduce((s, l) => s + l.cr, 0);
  if (dr !== cr) {
    throw new BusinessError('قيد الاسترداد غير متوازن', 422);
  }
  return lines;
}
