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

export function bookingServiceName(
  booking: { customTypeName?: string | null; type?: string; serviceType?: string },
  isAr: boolean,
) {
  const service = booking.type || booking.serviceType || '';
  const type = ({ flights: 'flight', hotels: 'hotel', packages: 'package', visas: 'visa' } as Record<string, string>)[service] ?? service;
  return booking.customTypeName || (TYPE_LABELS[type] ?? TYPE_LABELS.other)![isAr ? 'ar' : 'en'];
}
