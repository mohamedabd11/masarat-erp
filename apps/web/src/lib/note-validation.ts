import { BusinessError } from './api-auth';
import { adjustmentRate, reversalItems } from './refund-document';
import type { ZatcaExemptionReason } from '@masarat/zatca';

const exemptions = new Set<ZatcaExemptionReason>([
  'VATEX-SA-29', 'VATEX-SA-29-7', 'VATEX-SA-30', 'VATEX-SA-32', 'VATEX-SA-33',
  'VATEX-SA-34-1', 'VATEX-SA-34-2', 'VATEX-SA-EDU-DTT', 'VATEX-SA-HEA-DTT',
]);

function invalid(): never {
  throw new BusinessError('تفاصيل بنود الإشعار لا تطابق المبالغ أو التصنيف الضريبي', 422);
}

// Standalone notes can omit their breakdown. If provided, reconcile it to the
// amounts actually posted, without inferring a tax policy from a missing sale.
export function validateStandaloneCredit(raw: unknown, net: number, vat: number) {
  const items = reversalItems(raw);
  if (!items) return;
  let subtotal = 0n;
  let tax = 0n;
  for (const item of items) {
    const category = item.vatCategory ?? (item.vatHalalas > 0 ? 'S' : 'Z');
    if (!item.description.trim() || !Number.isSafeInteger(item.quantity)
        || ![item.vatHalalas, item.totalHalalas].every(x => Number.isSafeInteger(x) && x >= 0)
        || !['S','Z','E','O'].includes(category)
        || (category !== 'S' && item.vatHalalas !== 0)
        || (item.exemptionReason != null && (category === 'S' || !exemptions.has(item.exemptionReason)))) invalid();
    const amount = BigInt(item.quantity) * BigInt(item.unitPriceHalalas);
    if (amount + BigInt(item.vatHalalas) !== BigInt(item.totalHalalas)) invalid();
    if (item.vatRateBps != null) {
      const rate = item.vatRateBps;
      if (!Number.isSafeInteger(rate) || rate < 0 || rate > 10000
          || (category === 'S') !== (rate > 0)
          || (amount * BigInt(rate) + 5000n) / 10000n !== BigInt(item.vatHalalas)) invalid();
    }
    subtotal += amount;
    tax += BigInt(item.vatHalalas);
  }
  if (subtotal !== BigInt(net) || tax !== BigInt(vat)) invalid();
}

export function checkNoteAmounts(value: object, net: number, vat: number) {
  const fields = value as Record<string, unknown>;
  for (const [field, amount] of Object.entries({subtotalHalalas: net, vatHalalas: vat, totalHalalas: net + vat})) {
    if (Object.hasOwn(fields, field) && fields[field] !== amount) invalid();
  }
}

// The debit API has no allocation per original supply. Only a uniform
// classification can safely be carried over without choosing a tax policy.
export function debitTreatment(raw: unknown, net: number, tax: number) {
  const items = reversalItems(raw);
  if (!items) return undefined;
  const first = items[0]!;
  const category = first.vatCategory ?? (first.vatHalalas ? 'S' : 'Z');
  const reason = first.exemptionReason;
  const rate = adjustmentRate(items, 0);
  if (items.some(i => (i.vatCategory ?? (i.vatHalalas ? 'S' : 'Z')) !== category
      || i.exemptionReason !== reason)) {
    throw new BusinessError('الفاتورة تجمع معاملات ضريبية مختلفة. لا يمكن احتساب الإشعار المدين بنسبة متوسطة', 422);
  }
  if (!['S', 'Z', 'E', 'O'].includes(category) || (category !== 'S' && tax !== 0)
      || (reason != null && (category === 'S' || !exemptions.has(reason)))
      || items.some(i => !Number.isSafeInteger(i.vatHalalas) || !Number.isSafeInteger(i.totalHalalas)
        || i.vatHalalas < 0 || i.totalHalalas < i.vatHalalas)
      || items.reduce((sum,i) => sum + BigInt(i.totalHalalas), 0n) !== BigInt(net) + BigInt(tax)
      || items.reduce((sum,i) => sum + BigInt(i.vatHalalas), 0n) !== BigInt(tax)) invalid();
  // Without a declared rate, check the actual ratio used by the route against
  // each supply too. Equal categories alone can hide different historic rates.
  const numerator = BigInt(rate || tax);
  const divisor = BigInt(rate ? 10000 : net);
  if (divisor > 0n && items.some(i => {
    const expected = (BigInt(i.totalHalalas - i.vatHalalas) * numerator + divisor / 2n) / divisor;
    return Math.abs(Number(expected) - i.vatHalalas) > 1;
  })) invalid();
  return { vatCategory: category, exemptionReason: reason, ...(rate ? { vatRateBps: rate } : {}) };
}
