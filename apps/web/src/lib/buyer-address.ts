export const BUYER_ADDRESS_FIELDS = [
  ['buildingNumber', 'رقم المبنى', 'Building number'],
  ['streetName', 'الشارع', 'Street'],
  ['district', 'الحي', 'District'],
  ['city', 'المدينة', 'City'],
  ['postalCode', 'الرمز البريدي', 'Postal code'],
] as const;

type Field = typeof BUYER_ADDRESS_FIELDS[number][0];
export type BuyerAddress = Record<Field, string> & { countryCode: 'SA' };

export const BUYER_ADDRESS_ERROR_AR = 'أدخل العنوان الوطني كاملًا، مع رقم مبنى من 4 أرقام ورمز بريدي من 5 أرقام.';
export const BUYER_ADDRESS_ERROR_EN = 'Enter the full national address with a 4-digit building number and a 5-digit postal code.';

export function buyerAddressFromForm(data: FormData) {
  const fields = Object.fromEntries(BUYER_ADDRESS_FIELDS.map(([key]) => [key, String(data.get(key) ?? '').trim()]));
  return Object.values(fields).some(Boolean) ? fields : null;
}

export function readBuyerAddress(input: unknown): BuyerAddress | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const address = { countryCode: 'SA' } as BuyerAddress;
  for (const [field] of BUYER_ADDRESS_FIELDS) {
    const value = raw[field];
    if (typeof value !== 'string' || !value.trim() || value.length > 120) return null;
    address[field] = value.trim();
  }
  if (!/^\d{4}$/.test(address.buildingNumber) || !/^\d{5}$/.test(address.postalCode)) return null;
  return address;
}

export function buyerAddressText(address: BuyerAddress | null | undefined): string {
  return address ? [address.buildingNumber, address.streetName, address.district, address.city, address.postalCode].join('، ') : '';
}
