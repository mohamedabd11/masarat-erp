import { GL } from './gl-accounts';
import { allocateExact, reversalShare } from './reversal-allocation';
import type { ReversalHistory } from './recognition-reversal';
import { BusinessError } from './api-auth';
import { calculateRefundTax, type RefundTaxResult } from './refund-tax';
import { parseStoredInvoiceItems, type ZatcaRecordItem } from './zatca-einvoice';

export interface RefundDocumentItem extends ZatcaRecordItem {
  descriptionEn: string | null;
}

export interface RefundDocumentInput {
  history?: ReversalHistory;
  originalItems?:          ZatcaRecordItem[];
  originalTotalHalalas:    number;
  originalVatHalalas:      number;
  cancelledTotalHalalas:   number;
  cancellationFeeHalalas:  number;
  isEInvoice:              boolean;
  /** Statutory rate captured on the booking line: 1500 = 15%. */
  vatRateBps:              number;
}

export interface RefundDocumentResult extends RefundTaxResult {
  /** Exact credit-note lines, preserving S/Z/E/O tax categories when available. */
  items?: RefundDocumentItem[];
}

// A nonempty, unreadable snapshot is evidence of a broken document.
// Do not downgrade it to the legacy path for invoices that never had lines.
export function reversalItems(raw: unknown): ZatcaRecordItem[] | undefined {
  if (raw == null || (Array.isArray(raw) && raw.length === 0)) return undefined;
  const items = parseStoredInvoiceItems(raw);
  if (!items || items.some((item, i) => !Number.isFinite(item.quantity) || item.quantity <= 0
      || !Number.isSafeInteger(item.unitPriceHalalas) || item.unitPriceHalalas < 0
      || (Array.isArray(raw) && (
        (raw[i].vatCategory != null && !item.vatCategory)
        || (raw[i].vatRateBps != null && item.vatRateBps == null)
        || (raw[i].exemptionReason != null && !item.exemptionReason))))) {
    throw new BusinessError('تعذر التحقق من بنود الفاتورة الأصلية. يلزم مراجعتها قبل العكس', 422);
  }
  return items;
}

// A single-rate adjustment must not silently select the highest or average rate.
export function adjustmentRate(items: ZatcaRecordItem[] | undefined, fallback: number, bookingRates: number[] = []): number {
  const rates = new Set(bookingRates);
  for (const item of items ?? []) {
    if (item.vatRateBps == null) continue;
    if (item.vatCategory === 'S') rates.add(item.vatRateBps);
    else if (item.vatRateBps !== 0) throw new BusinessError('معدل البند لا يطابق تصنيفه الضريبي', 422);
  }
  const [rate] = rates;
  if (rates.size > 1 || (rate != null && (!Number.isSafeInteger(rate) || rate <= 0 || rate > 10000))) {
    throw new BusinessError('تعذر تحديد معدل ضريبي موحد للإشعار. يلزم مراجعة بنود الفاتورة', 422);
  }
  return rate ?? fallback;
}

export function validateAggregateSupply(input: Pick<RefundDocumentInput,
  'isEInvoice' | 'originalTotalHalalas' | 'originalVatHalalas' | 'vatRateBps'>): void {
  if (!input.isEInvoice || !input.originalVatHalalas) return;
  const net = input.originalTotalHalalas - input.originalVatHalalas;
  const expectedVat = reversalShare(net, input.vatRateBps, 10_000);
  if (Math.abs(expectedVat - input.originalVatHalalas) > 1) {
    throw new BusinessError(
      'لا تتوفر تفاصيل ضريبية كافية لإصدار إشعار دائن صحيح لهذه الفاتورة القديمة',
      422,
    );
  }
}

/**
 * Build the monetary totals and optional item breakdown for a refund credit note.
 *
 * Agent invoices need this breakdown because their supplier pass-through is
 * outside scope (O), while only the agency fee is standard-rated (S). A single
 * aggregate line would apply the advertised VAT rate to the wrong base.
 */
export function buildRefundDocument(input: RefundDocumentInput): RefundDocumentResult {
  const tax = calculateRefundTax(input);
  const originalItems = input.originalItems;
  if (!originalItems || originalItems.length === 0) {
    validateAggregateSupply(input);
    return tax;
  }

  const parts = allocateSupply({ ...input, cancelledOriginalVatHalalas: tax.cancelledOriginalVatHalalas }, originalItems);
  const { cancelledVat, cancelledSubtotal, cancelledGross } = parts;

  if (input.cancellationFeeHalalas > 0) {
    const eligible = originalItems
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => {
        const category = item.vatCategory ?? (item.vatHalalas > 0 ? 'S' : 'Z');
        return input.isEInvoice
          ? category === 'S' && cancelledGross[index]! > 0
          : cancelledSubtotal[index]! > 0;
      })
      .map(({ index }) => index);

    const availableVat = eligible.reduce((sum, index) => sum + cancelledVat[index]!, 0);
    const availableSubtotal = eligible.reduce((sum, index) => sum + cancelledSubtotal[index]!, 0);
    if (availableVat < tax.cancellationFeeVatHalalas
        || availableSubtotal < tax.cancellationFeeNetHalalas) {
      throw new BusinessError(
        'رسوم الإلغاء تتجاوز الجزء الخاضع للضريبة في الإلغاء؛ يلزم إصدار فاتورة مستقلة للرسوم',
        422,
      );
    }

    const feeVatParts = allocateExact(
      tax.cancellationFeeVatHalalas,
      eligible.map(index => cancelledVat[index]!),
    );
    const feeNetParts = allocateExact(
      tax.cancellationFeeNetHalalas,
      eligible.map(index => cancelledSubtotal[index]!),
    );
    eligible.forEach((index, partIndex) => {
      cancelledVat[index]! -= feeVatParts[partIndex]!;
      cancelledSubtotal[index]! -= feeNetParts[partIndex]!;
      cancelledGross[index]! = cancelledSubtotal[index]! + cancelledVat[index]!;
    });
  }

  const items = creditItems(originalItems, parts);
  const itemTotal = items.reduce((sum, item) => sum + item.totalHalalas, 0);
  const itemVat = items.reduce((sum, item) => sum + item.vatHalalas, 0);
  if (itemTotal !== tax.creditNoteTotalHalalas || itemVat !== tax.creditNoteVatHalalas) {
    throw new BusinessError('تعذّر موازنة بنود الإشعار الدائن مع إجمالياته', 422);
  }

  return { ...tax, items };
}

type Supply = Pick<RefundDocumentInput, 'originalTotalHalalas' | 'originalVatHalalas' | 'cancelledTotalHalalas' | 'history'>
  & { cancelledOriginalVatHalalas: number; isEInvoice?: boolean; vatRateBps?: number };

// Linked notes use the same original line order and cumulative basis as refunds.
// The journal has already checked the VAT against the original sale.
export function linkedCreditItems(input: Supply, originalItems: ZatcaRecordItem[]) {
  return creditItems(originalItems, allocateSupply(input, originalItems));
}

function allocateSupply(input: Supply, originalItems: ZatcaRecordItem[]) {
  validateOriginalItems(input, originalItems);

  // Allocate the original supply before deducting the retained fee. Net
  // and VAT have independent cumulative totals, including prior fee VAT.
  const priorVat = input.history?.reversed.get(GL.vatPayable.code) ?? 0;
  const priorNet = (input.history?.cancelled ?? 0) - priorVat;
  const cancelledVat = allocateExact(input.cancelledOriginalVatHalalas,
    originalItems.map(item => item.vatHalalas), priorVat);
  const cancelledSubtotal = allocateExact(input.cancelledTotalHalalas - input.cancelledOriginalVatHalalas,
    originalItems.map(item => item.totalHalalas - item.vatHalalas), priorNet);
  const cancelledGross = cancelledSubtotal.map((net, i) => net + cancelledVat[i]!);

  return { cancelledVat, cancelledSubtotal, cancelledGross };
}

function creditItems(originalItems: ZatcaRecordItem[],
  { cancelledVat, cancelledSubtotal, cancelledGross }: ReturnType<typeof allocateSupply>): RefundDocumentItem[] {
  return originalItems.flatMap((item, index) => {
    const total = cancelledGross[index]!;
    if (total <= 0) return [];
    return [{
      description:      item.description,
      descriptionEn:    null,
      quantity:         1,
      unitPriceHalalas: cancelledSubtotal[index]!,
      vatHalalas:       cancelledVat[index]!,
      totalHalalas:     total,
      ...(item.vatRateBps == null ? {} : { vatRateBps: item.vatRateBps }),
      vatCategory:      item.vatCategory,
      exemptionReason:  item.exemptionReason,
    }];
  });
}

function validateOriginalItems(input: Supply, items: ZatcaRecordItem[]): void {
  const total = items.reduce((sum, item) => sum + item.totalHalalas, 0);
  const vat = items.reduce((sum, item) => sum + item.vatHalalas, 0);
  if (total !== input.originalTotalHalalas || vat !== input.originalVatHalalas) {
    throw new BusinessError('بنود الفاتورة الأصلية لا تطابق إجمالياتها', 422);
  }

  for (const item of items) {
    if (!Number.isSafeInteger(item.totalHalalas) || !Number.isSafeInteger(item.vatHalalas)
        || item.totalHalalas < 0 || item.vatHalalas < 0 || item.vatHalalas > item.totalHalalas) {
      throw new BusinessError('أحد بنود الفاتورة الأصلية غير صالح', 422);
    }
    if (item.vatCategory && (!['S', 'Z', 'E', 'O'].includes(item.vatCategory)
        || (item.vatCategory !== 'S' && item.vatHalalas !== 0))) {
      throw new BusinessError('تصنيف الضريبة لا يطابق بند الفاتورة الأصلية', 422);
    }
    if (!input.isEInvoice || input.vatRateBps === undefined) continue;

    const category = item.vatCategory ?? (item.vatHalalas > 0 ? 'S' : 'Z');
    const subtotal = item.totalHalalas - item.vatHalalas;
    if (category === 'S') {
      const expectedVat = reversalShare(subtotal, input.vatRateBps, 10_000);
      if (Math.abs(expectedVat - item.vatHalalas) > 1) {
        throw new BusinessError(
          'بند ضريبي قديم لا يوضح مبلغ المورد ورسوم الوكالة بصورة منفصلة',
          422,
        );
      }
    } else if (item.vatHalalas !== 0) {
      throw new BusinessError('بند غير خاضع يحتوي ضريبة غير صالحة', 422);
    }
  }
}
