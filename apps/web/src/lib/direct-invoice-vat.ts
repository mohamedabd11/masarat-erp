// The direct invoice API and its preview round non-negative VAT once per line.
// Return null for invalid inputs, keeping a genuine zero distinct from a failure.
export function directInvoiceVat(netHalalas: number, percent: number): number | null {
  if (!Number.isSafeInteger(netHalalas) || netHalalas < 0
      || !Number.isSafeInteger(percent) || percent < 0 || percent > 100) return null;
  return Number((BigInt(netHalalas) * BigInt(percent) + 50n) / 100n);
}
