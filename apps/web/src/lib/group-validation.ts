import { eq } from 'drizzle-orm';
import { db } from './db';
import { agencies } from './schema';
import { groupPriceAmounts } from './group-pricing';
import { isIsoDate } from './hr-validation';

export function validateGroupInput(body: Record<string, unknown>, create = false): string | null {
  if (create || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 200) return 'اسم المجموعة مطلوب وبحد أقصى 200 حرف';
  }
  if ((create || body.priceIncludesVat !== undefined) && typeof body.priceIncludesVat !== 'boolean') return 'اختر صراحة هل السعر شامل الضريبة أم قبلها';
  if (body.pricePerPersonHalalas !== undefined && (!Number.isSafeInteger(body.pricePerPersonHalalas) || Number(body.pricePerPersonHalalas) < 0)) return 'سعر الفرد غير صالح';
  if (body.capacity != null && (!Number.isInteger(body.capacity) || Number(body.capacity) < 1)) return 'الطاقة الاستيعابية يجب أن تكون عددًا صحيحًا موجبًا';
  if (body.serviceType !== undefined && !['umrah','hajj','package','flight_hotel','other'].includes(String(body.serviceType))) return 'نوع خدمة المجموعة غير صالح';
  for (const field of ['departureDate','returnDate']) if (body[field] != null && body[field] !== '' && !isIsoDate(body[field])) return 'تاريخ المجموعة غير صالح';
  if (body.departureDate && body.returnDate && String(body.returnDate) < String(body.departureDate)) return 'تاريخ العودة يسبق السفر';
  if (body.notes != null && (typeof body.notes !== 'string' || body.notes.length > 4000)) return 'ملاحظات المجموعة غير صالحة';
  return null;
}

export async function validateGroupPrice(agencyId: string, entered: number, basis: boolean | null): Promise<boolean> {
  if (basis == null) return true; // Existing groups need an explicit choice before billing.
  const [agency] = await db.select({ registered: agencies.isVatRegistered, rate: agencies.vatRate }).from(agencies).where(eq(agencies.id, agencyId));
  if (!agency) return false;
  try { groupPriceAmounts(entered, basis, agency.registered, agency.rate ?? 15); return true; } catch { return false; }
}
