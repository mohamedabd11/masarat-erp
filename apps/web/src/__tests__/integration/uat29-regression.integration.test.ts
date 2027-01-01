import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, users, customers, suppliers, groupTrips, groupTripMembers, bookings, bookingLines, journalEntries } from '@/lib/schema';
import { GET as detail, PATCH as editGroup } from '@/app/api/group-trips/[id]/route';
import { POST as createGroup } from '@/app/api/group-trips/route';
import { POST as addMember } from '@/app/api/group-trips/[id]/members/route';
import { PATCH as editMember } from '@/app/api/group-trips/[id]/members/[memberId]/route';
import { POST as bulk } from '@/app/api/group-trips/[id]/members/bulk-update/route';
import { POST as bind } from '@/app/api/group-trips/[id]/members/[memberId]/billing/route';
import { POST as issue } from '@/app/api/invoices/create/route';
import { GET as supplierOptions } from '@/app/api/bookings/supplier-options/route';
import { GET as supplierDirectory } from '@/app/api/suppliers/route';
import { GET as listBookings } from '@/app/api/bookings/route';
import { GET as accountStatus } from '@/app/api/auth/account-status/route';
import { POST as adminAction } from '@/app/api/admin/action/route';
import { getDashboardReport } from '@/lib/reports-dashboard';
import { bookingServiceName } from '@/lib/booking-voucher';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp: () => {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: async (token: string) => { if (!identities[token]) throw Error('invalid'); return identities[token]; }, getUser: async (uid: string) => { const u = Object.values(identities).find(x => x.uid === uid)!; return { email: u.email, disabled: false, customClaims: { agencyId: u.agencyId, role: u.role } }; } }) }));
vi.mock('@/lib/zatca-einvoice', async original => ({ ...await original<typeof import('@/lib/zatca-einvoice')>(), submitInvoiceToZatca: vi.fn().mockResolvedValue({ status: 'skipped' }) }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => ({ success: true }), getClientIp: () => '127.0.0.1', rateLimitHeaders: () => ({}) }));
const a = 'uat29-' + crypto.randomUUID(), b = a + 'other';
const identities: Record<string, { uid: string; agencyId: string; role: string; email?: string }> = {
 owner: { uid: a, agencyId: a, role: 'owner' }, agent: { uid: a + 'agent', agencyId: a, role: 'agent' }, viewer: { uid: a + 'viewer', agencyId: a, role: 'viewer' },
 other: { uid: b, agencyId: b, role: 'owner' }, root: { uid: 'platform', agencyId: '', role: 'owner', email: 'platform@example.invalid' },
};
function req(path: string, body?: object, token = 'owner', method?: string) { return new Request('http://localhost/api/' + path, { method: method ?? (body ? 'POST' : 'GET'), headers: { authorization: 'Bearer ' + token }, body: body && JSON.stringify(body) }); }
async function ok(p: Promise<Response>, expected = 200) { const r = await p, d = await r.json(); expect(r.status, JSON.stringify(d)).toBe(expected); return d; }
async function seed(serviceType = 'other', capacity = 2) { const id = crypto.randomUUID(); await getTestDb().insert(groupTrips).values({ id, agencyId: a, name: 'Fixture group', serviceType, capacity, status: 'open', priceIncludesVat: false, pricePerPersonHalalas: 2000, departureDate: '2099-12-24' }); return { params: { id } }; }
async function add(ctx: Awaited<ReturnType<typeof seed>>, name = 'عضو') { return (await ok(addMember(req('group-trips/' + ctx.params.id + '/members', { nameAr: name }), ctx), 201)).member; }
beforeEach(async () => {
 if (SKIP_IF_NO_DB) return;
 vi.stubEnv('SUPER_ADMIN_EMAIL', 'platform@example.invalid');
 await getTestDb().insert(agencies).values([{ id: a, nameAr: 'اختبار A', plan: 'trial', subscriptionStatus: 'trial', trialEndDate: new Date('2099-01-01') }, { id: b, nameAr: 'اختبار B', plan: 'lifetime', subscriptionStatus: 'lifetime' }]);
 await getTestDb().insert(users).values(Object.values(identities).filter(x => x.agencyId).map(x => ({ id: x.uid, agencyId: x.agencyId, email: x.uid + '@example.invalid', role: x.role, isActive: true })));
 await getTestDb().insert(customers).values({ id: a + 'c', agencyId: a, nameAr: 'مشترٍ اختباري' });
});
afterEach(async () => { vi.unstubAllEnvs(); if (SKIP_IF_NO_DB) return;
 for (const t of ['group_trip_members','group_trips','audit_log','idempotency_keys','invoices','booking_lines','bookings','journal_lines','journal_entries','agency_counters','customers','suppliers','users']) await sql(`DELETE FROM ${t} WHERE agency_id IN ('${a}','${b}')`);
 await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`);
});
afterAll(closeTestDb);
describe.skipIf(SKIP_IF_NO_DB)('UAT29 observed UAT28 regressions on real routes', () => {
 it('requires an explicit group classification before creating a new group', async () => {
  const payload = { name: 'مجموعة عامة', priceIncludesVat: false, pricePerPersonHalalas: 2000 };
  await ok(createGroup(req('group-trips', payload)), 400);
  expect(await getTestDb().select().from(groupTrips).where(eq(groupTrips.agencyId, a))).toEqual([]);
  const made = await ok(createGroup(req('group-trips', { ...payload, serviceType: 'other' })), 201);
  expect(made.trip.serviceType).toBe('other');
 });
 it.each(['other','package','umrah','flight_hotel'])('keeps %s consistent in new booking, line and future revenue journal', async serviceType => {
  const ctx = await seed(serviceType), member = await add(ctx);
  const linked = await ok(bind(req('group-trips/billing', { customerId: a + 'c', expectedTotalHalalas: 2000, expectedServiceType: serviceType }), { params: { ...ctx.params, memberId: member.id } }));
  const issued = await ok(issue(req('invoices/create', { bookingId: linked.bookingId, idempotencyKey: crypto.randomUUID() })));
  const expected = serviceType === 'other' ? 'group_trip' : serviceType;
  const [booking] = await getTestDb().select().from(bookings).where(eq(bookings.id, linked.bookingId));
  expect(booking!.serviceType).toBe(expected);
  expect((await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId, linked.bookingId))).every(x => x.serviceType === expected)).toBe(true);
  const [journal] = await getTestDb().select().from(journalEntries).where(eq(journalEntries.sourceId, issued.invoiceId));
  expect(journal!.serviceType).toBe(expected);
  if (expected === 'group_trip') { expect(journal!.descriptionAr).toContain('رحلة مجموعة'); expect(journal!.descriptionAr).not.toContain('عمرة'); }
 });
 it('leaves an old Umrah booking unchanged after an explicit classification edit and rejects stale billing intent', async () => {
  const ctx = await seed('umrah'), first = await add(ctx), second = await add(ctx);
  const old = await ok(bind(req('group-trips/billing', { customerId: a + 'c', expectedTotalHalalas: 2000 }), { params: { ...ctx.params, memberId: first.id } }));
  await ok(editGroup(req('group-trips/' + ctx.params.id, { serviceType: 'other' }, 'owner', 'PATCH'), ctx));
  await ok(bind(req('group-trips/billing', { customerId: a + 'c', expectedTotalHalalas: 2000, expectedServiceType: 'umrah' }), { params: { ...ctx.params, memberId: second.id } }), 409);
  const fresh = await ok(bind(req('group-trips/billing', { customerId: a + 'c', expectedTotalHalalas: 2000, expectedServiceType: 'other' }), { params: { ...ctx.params, memberId: second.id } }));
  expect((await getTestDb().select().from(bookings).where(eq(bookings.id, old.bookingId)))[0]!.serviceType).toBe('umrah');
  expect((await getTestDb().select().from(bookings).where(eq(bookings.id, fresh.bookingId)))[0]!.serviceType).toBe('group_trip');
 });
 it('excludes cancelled members from occupancy and every visa stage while retaining their historical records', async () => {
  const ctx = await seed(), first = await add(ctx), second = await add(ctx);
  for (const member of [first, second]) await ok(editMember(req('group-trips/member', { status: 'cancelled' }, 'owner', 'PATCH'), { params: { ...ctx.params, memberId: member.id } }));
  expect((await ok(detail(req('group-trips/' + ctx.params.id), ctx))).stats).toMatchObject({ total: 2, active: 0, cancelled: 2, visaPending: 0, visaApplied: 0, visaApproved: 0, visaReceived: 0, visaRejected: 0 });
  await add(ctx, 'عضو جديد');
  expect((await ok(detail(req('group-trips/' + ctx.params.id), ctx))).stats).toMatchObject({ total: 3, active: 1, cancelled: 2, visaPending: 1 });
  expect((await getTestDb().select().from(groupTripMembers).where(eq(groupTripMembers.groupTripId, ctx.params.id)))).toHaveLength(3);
 });
 it('serializes simultaneous seat reservations and guards individual/bulk reactivation and capacity reduction', async () => {
  const ctx = await seed('other', 1), reserved = await add(ctx);
  await ok(editMember(req('group-trips/member', { status: 'cancelled' }, 'owner', 'PATCH'), { params: { ...ctx.params, memberId: reserved.id } }));
  const results = await Promise.all([1,2].map(n => addMember(req('group-trips/members', { nameAr: 'R' + n }), ctx)));
  expect(results.map(x => x.status).sort()).toEqual([201,409]);
  await ok(editMember(req('group-trips/member', { status: 'confirmed' }, 'owner', 'PATCH'), { params: { ...ctx.params, memberId: reserved.id } }), 409);
  await ok(bulk(req('group-trips/bulk', { memberIds: [reserved.id], status: 'confirmed' }), ctx), 409);
  await getTestDb().update(groupTrips).set({ capacity: 2 }).where(eq(groupTrips.id, ctx.params.id)); await add(ctx);
  await ok(editGroup(req('group-trips/' + ctx.params.id, { capacity: 1 }, 'owner', 'PATCH'), ctx), 409);
  await ok(detail(req('group-trips/' + ctx.params.id, undefined, 'other'), ctx), 404);
 });
 it('allows operational supplier identity selection without granting supplier directory or financial access', async () => {
  await getTestDb().insert(suppliers).values([{ id: a + 's', agencyId: a, nameAr: 'مورد الاختبار', balanceHalalas: 999999, email: 'private@example.invalid' }, { id: b + 's', agencyId: b, nameAr: 'مورد آخر' }]);
  const selected = await ok(supplierOptions(req('bookings/supplier-options?q=مورد', undefined, 'agent')));
  expect(selected.suppliers).toEqual([{ id: a + 's', nameAr: 'مورد الاختبار', nameEn: null }]);
  await ok(supplierDirectory(req('suppliers', undefined, 'agent')), 403);
  await ok(supplierOptions(req('bookings/supplier-options', undefined, 'viewer')), 403);
 });
 it('groups and labels aliases, every built-in service and distinct custom services without repeating Other', async () => {
  const types = ['transfer','transport','hajj','cruise','family_visit','flight_hotel','custom','custom','unknown1','unknown2'];
  await getTestDb().insert(bookings).values(types.map((serviceType, n) => ({ id: a + n, agencyId: a, bookingNumber: 'T' + n, serviceType, customTypeName: serviceType === 'custom' ? 'خدمة ' + n : null, totalPriceHalalas: 100, createdAt: new Date('2026-01-10') })));
  const report = await getDashboardReport(getTestDb() as never, a, { year: 2026, from: '2026-01-01', to: '2026-12-31' });
  expect(report.typeMix.reduce((s,x) => s + x.count,0)).toBe(10);
  expect(report.typeMix.find(x => x.type === 'transfer')!.count).toBe(2);
  expect(report.typeMix.filter(x => bookingServiceName({serviceType:x.type,customTypeName:x.customTypeName},true) === 'خدمات أخرى')).toHaveLength(1);
  expect(new Set(report.typeMix.map(x => bookingServiceName({serviceType:x.type,customTypeName:x.customTypeName},true))).size).toBe(report.typeMix.length);
 });
 it.each([['active',30],['active',365],['lifetime',0],['expired',-1]] as const)('suspends and restores %s with saved duration %i without extending it', async (status, days) => {
  const end = days ? new Date(Date.now() + days * 86400000) : null;
  await getTestDb().update(agencies).set({ plan: status === 'lifetime' ? 'lifetime' : 'active', subscriptionStatus: status, subscriptionEndDate: end, subscriptionStartsAt: new Date('2025-01-01'), trialEndDate: null, maxUsers: 5 }).where(eq(agencies.id, a));
  const before = (await getTestDb().select().from(agencies).where(eq(agencies.id,a)))[0]!;
  await ok(adminAction(req('admin/action', { agencyId:a,action:'suspend' },'root')));
  expect((await ok(accountStatus(req('auth/account-status')))).agency.subscriptionStatus).toBe('suspended');
  await ok(listBookings(req('bookings')),403);
  await ok(adminAction(req('admin/action', { agencyId:a,action:'reactivate' },'root')));
  const after = (await getTestDb().select().from(agencies).where(eq(agencies.id,a)))[0]!;
  expect(after).toMatchObject({ plan:before.plan,subscriptionStatus:status,subscriptionEndDate:before.subscriptionEndDate,subscriptionStartsAt:before.subscriptionStartsAt,maxUsers:5,isActive:true });
  await ok(listBookings(req('bookings')),status === 'expired' ? 403 : 200);
 });
});
