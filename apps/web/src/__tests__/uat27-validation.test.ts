import { describe, expect, it } from 'vitest';
import { prepareQuote } from '@/lib/quote-presentation';
import { invalidBookingDates } from '@/lib/booking-dates';
import { effectiveSubscriptionStatus, resumedSubscriptionStatus } from '@/lib/subscription-state';
import { presentAuditDetails } from '@/lib/audit-presentation';
const now = new Date('2026-12-23T10:00:00Z');
describe('UAT27 date validation, preserved entitlements and permission audit presentation', () => {
 it('rejects quote expiry before issue even for a draft, but accepts valid historic drafts', () => {
  const base = { customerName: 'Buyer', items: [{ serviceType: 'transfer', quantity: 1, unitPriceSAR: 100 }], issueDate: '2025-01-02', status: 'draft' };
  expect(() => prepareQuote({ ...base, validUntil: '2025-01-01' }, now)).toThrow('تاريخ الصلاحية');
  expect(prepareQuote({ ...base, validUntil: '2025-01-03' }, now).validUntil).toBe('2025-01-03');
  expect(() => prepareQuote({ ...base, validUntil: '2026-02-30' }, now)).toThrow();
 });
 it.each(['travelDate', 'departureDate'])('rejects transport return before %s, accepts equal date and one way', start => {
  expect(invalidBookingDates({ [start]: '2026-12-24', returnDate: '2026-12-23' })).toBeTruthy();
  expect(invalidBookingDates({ [start]: '2026-12-24', returnDate: '2026-12-24' })).toBeNull();
  expect(invalidBookingDates({ [start]: '2026-12-24' })).toBeNull();
  expect(invalidBookingDates({ [start]: '2026-02-30' })).toBeTruthy();
 });
 it('requires hotel checkout after checkin but does not compare passport dates to travel', () => {
  expect(invalidBookingDates({ hotelCheckIn: '2026-12-24', hotelCheckOut: '2026-12-24' })).toBeTruthy();
  expect(invalidBookingDates({ hotelCheckIn: '2026-12-24', hotelCheckOut: '2026-12-25', passportIssue: 'invalid' })).toBeNull();
 });
 it.each([
  ['trial', '2026-12-24', null, 'trial'], ['trial', '2026-12-22', null, 'expired'],
  ['active', null, '2027-01-23', 'active'], ['active', null, '2027-12-23', 'active'],
  ['active', null, '2026-12-22', 'expired'], ['lifetime', null, null, 'lifetime'],
  ['active', null, null, null],
 ])('resumes %s from saved dates without creating time', (plan, trialEndDate, subscriptionEndDate, expected) => {
  const agency = { plan, subscriptionStatus: 'suspended', trialEndDate, subscriptionEndDate };
  expect(effectiveSubscriptionStatus(agency, now)).toBe('suspended');
  expect(resumedSubscriptionStatus(agency, now)).toBe(expected);
 });
 it('marks expired paid terms on the server and blocks deactivated lifetime accounts', () => {
  expect(effectiveSubscriptionStatus({ subscriptionStatus: 'active', subscriptionEndDate: '2026-12-22' }, now)).toBe('expired');
  expect(effectiveSubscriptionStatus({ subscriptionStatus: 'lifetime', isActive: false }, now)).toBe('suspended');
 });
 it.each([true, false])('shows target, actual role and readable section permissions (Arabic=%s)', isAr => {
  const data = presentAuditDetails({ targetUserId: 'fixture-user', targetUserNameAr: 'مستخدم اختباري', role: 'accountant', permissions: '["invoices","audit_logs"]', isActive: true }, isAr);
  expect(data.map(x => x.value)).toContain('مستخدم اختباري');
  expect(data.map(x => x.value).join(' ')).toContain(isAr ? 'الفواتير' : 'Invoices');
  expect(data.map(x => x.value).join(' ')).toContain(isAr ? 'سجل المراجعة' : 'Audit Log');
  expect(presentAuditDetails({ password: 'hidden', email: 'hidden' }, isAr)).toEqual([]);
 });
});
