const TYPE_LABELS: Record<string, { ar: string; en: string }> = {
  flight:       { ar: 'طيران',        en: 'Flight' },
  hotel:        { ar: 'فندق',         en: 'Hotel' },
  flight_hotel: { ar: 'طيران + فندق', en: 'Flight + Hotel' },
  package:      { ar: 'باقة سياحية',  en: 'Package' },
  umrah:        { ar: 'عمرة',         en: 'Umrah' },
  hajj:         { ar: 'حج',           en: 'Hajj' },
  visa:         { ar: 'تأشيرة',       en: 'Visa' },
  insurance:    { ar: 'تأمين سفر',    en: 'Insurance' },
  transfer:     { ar: 'نقل',          en: 'Transfer' },
  family_visit: { ar: 'زيارة عائلية', en: 'Family Visit' },
  transport:    { ar: 'نقل',          en: 'Transfer' },
  group_trip:   { ar: 'رحلة مجموعة',  en: 'Group Trip' },
  custom:       { ar: 'خدمة مخصصة',   en: 'Custom Service' },
  other:        { ar: 'خدمات أخرى',   en: 'Other Services' },
  cruise:       { ar: 'رحلة بحرية',   en: 'Cruise' },
};

type SaleAmounts = {
  totalPriceHalalas?: number;
  grandTotalHalalas?: number;
  pricing?: { totalAmount?: number; vatAmount?: number };
};

export function bookingSaleAmounts(booking: SaleAmounts) {
  const totalHalalas = booking.totalPriceHalalas ?? booking.grandTotalHalalas ?? booking.pricing?.totalAmount ?? 0;
  const vatHalalas = Math.min(totalHalalas, Math.max(0, Number(booking.pricing?.vatAmount) || 0));
  return { totalHalalas, vatHalalas, sellingHalalas: totalHalalas - vatHalalas };
}

export function bookingServiceType(value: string): string {
 const type = ({ flights:'flight', hotels:'hotel', packages:'package', visas:'visa', transport:'transfer' } as Record<string,string>)[value] ?? value;
 return Object.hasOwn(TYPE_LABELS, type) ? type : 'other';
}
export function bookingServiceName(booking: { customTypeName?: string | null; type?: string; serviceType?: string }, isAr: boolean) {
 const type = bookingServiceType(booking.type || booking.serviceType || '');
 return booking.customTypeName || TYPE_LABELS[type]![isAr ? 'ar' : 'en'];
}

const DETAIL_LABELS: Record<string, Record<string, [string, string]>> = {
 roomType: { single:['مفردة','Single'], double:['مزدوجة','Double'], triple:['ثلاثية','Triple'], quad:['رباعية','Quad'], suite:['جناح','Suite'] },
 boardType: { ro:['غرفة فقط','Room only'], bb:['إفطار','Bed and breakfast'], hb:['نصف إقامة','Half board'], fb:['إقامة كاملة','Full board'], ai:['شامل','All inclusive'] },
 flightClass: { economy:['اقتصادية','Economy'], business:['أعمال','Business'], first:['أولى','First'], premium:['اقتصادية ممتازة','Premium economy'] },
};
export function bookingDetailValue(field: string, value: unknown, isAr: boolean): unknown {
 return typeof value === 'string' ? DETAIL_LABELS[field]?.[value.toLowerCase()]?.[isAr ? 0 : 1] ?? value : value;
}
