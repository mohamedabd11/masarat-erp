// Keep line additions, booking creation and invoice checks on the same basis.
export const bookingRates = new Set([0, 500, 1000, 1500, 2000]);

export function bookingVat(price: number, cost: number, model: string, rateBps: number): number {
  const base = model === 'agent' ? Math.max(0, price - cost) : price;
  return Number((BigInt(base) * BigInt(rateBps) + 5000n) / 10000n);
}
