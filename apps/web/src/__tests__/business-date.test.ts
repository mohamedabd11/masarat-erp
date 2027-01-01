import { expect, it } from 'vitest';
import { todayIsoDate } from '@/lib/report-dates';
import { dateInTimeZone } from '@/lib/hr-validation';

it('uses the same Riyadh business day for reports and payroll across UTC midnight', () => {
  for (const [instant, day] of [
    ['2026-12-21T20:59:59Z','2026-12-21'],
    ['2026-12-21T21:00:00Z','2026-12-22'],
    ['2026-12-31T22:00:00Z','2027-01-01'],
  ]) {
    expect(todayIsoDate(new Date(instant!))).toBe(day);
    expect(todayIsoDate(new Date(instant!))).toBe(dateInTimeZone(new Date(instant!)));
  }
});
