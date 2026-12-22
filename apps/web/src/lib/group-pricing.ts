import { bookingRates, bookingVat } from './booking-vat';

/** Entered prices retain their explicit basis, with all amounts in halalas. */
export function groupPriceAmounts(entered: number, includesVat: boolean, registered: boolean, vatRate: number) {
  const rateBps = registered ? vatRate * 100 : 0;
  if (!Number.isSafeInteger(entered) || entered < 0 || typeof includesVat !== 'boolean' || !bookingRates.has(rateBps)) throw new Error('سعر المجموعة أو طريقة احتساب الضريبة غير صالحة');
  const divisor = BigInt(10000 + rateBps);
  const net = includesVat ? Number((BigInt(entered) * 10000n + divisor / 2n) / divisor) : entered;
  const vat = includesVat ? entered - net : bookingVat(net, 0, 'principal', rateBps);
  const total = net + vat;
  if (![net, vat, total].every(Number.isSafeInteger)) throw new Error('السعر يتجاوز النطاق الآمن');
  return { net, vat, total, rateBps, vatCategory: registered ? 'S' as const : 'O' as const };
}
