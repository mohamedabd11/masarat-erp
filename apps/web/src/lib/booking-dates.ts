import { isStrictIsoDate } from './report-dates';
/** Only service dates; passenger identity document dates are independent. */
export function invalidBookingDates(details: Record<string, unknown>): string | null {
  for (const [start, end, strict] of [
    ['travelDate', 'returnDate', false], ['departureDate', 'returnDate', false],
    ['hotelCheckIn', 'hotelCheckOut', true], ['checkIn', 'checkOut', true],
  ] as const) {
    const a = details[start], b = details[end];
    for (const value of [a, b]) if (value != null && value !== '' && (typeof value !== 'string' || !isStrictIsoDate(value))) return 'تاريخ الخدمة غير صالح';
    if (typeof a === 'string' && a && typeof b === 'string' && b && (strict ? b <= a : b < a)) return 'تاريخ النهاية لا يسبق البداية، ومغادرة الفندق تكون بعد الدخول';
  }
  return null;
}
