import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, users, customers, employees, suppliers, bookings, bookingLines, bankAccounts, journalLines, supplierPayments } from '@/lib/schema';
import { GET as buyerOptions } from '@/app/api/invoices/customer-options/route';
import { PATCH as updateCustomer } from '@/app/api/customers/[id]/route';
import { POST as createEmployee } from '@/app/api/employees/route';
import { PATCH as updateEmployee } from '@/app/api/employees/[id]/route';
import { POST as attendance } from '@/app/api/employees/attendance/route';
import { POST as supplierPay } from '@/app/api/supplier-payments/create/route';
import { GET as supplierPreview } from '@/app/api/supplier-payments/preview/route';
import { GET as accountStatus } from '@/app/api/auth/account-status/route';
import { GET as listBookings } from '@/app/api/bookings/route';
import { GET as settings } from '@/app/api/settings/route';
import { GET as audit } from '@/app/api/audit-log/route';
import { POST as adminAction } from '@/app/api/admin/action/route';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp: () => {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: async (token: string) => { if (!identities[token]) throw Error('invalid'); return identities[token]; }, getUser: async (uid: string) => { const user = Object.values(identities).find(x => x.uid === uid)!; return { uid, disabled: false, customClaims: { agencyId: user.agencyId, role: user.role } }; } }) }));
const root = 'follow-' + crypto.randomUUID(), a = root + 'a', b = root + 'b';
const identities: Record<string, { uid: string; agencyId: string; role: string; email?: string }> = {
 owner: { uid: a, agencyId: a, role: 'owner' }, other: { uid: b, agencyId: b, role: 'owner' },
 accountant: { uid: a + 'acc', agencyId: a, role: 'accountant' }, viewer: { uid: a + 'view', agencyId: a, role: 'viewer' },
 root: { uid: root, agencyId: '', role: 'owner', email: 'platform@example.invalid' },
};
function req(path: string, body?: object, token = 'owner', method?: string) { return new Request('http://localhost/api/' + path, { method: method ?? (body ? 'POST' : 'GET'), headers: { authorization: 'Bearer ' + token }, body: body && JSON.stringify(body) }); }
async function check(p: Promise<Response>, status = 200) { const res = await p, data = await res.json(); expect(res.status, JSON.stringify(data)).toBe(status); return data; }
beforeEach(async () => {
 if (SKIP_IF_NO_DB) return;
 vi.stubEnv('SUPER_ADMIN_EMAIL', 'platform@example.invalid');
 await getTestDb().insert(agencies).values([{ id: a, nameAr: 'وكالة A', subscriptionStatus: 'trial', plan: 'trial', trialEndDate: new Date(Date.now() + 86400000), contactEmail: 'contact-a@example.invalid', contactPhone: '111', contactHours: '9–5' }, { id: b, nameAr: 'وكالة B', subscriptionStatus: 'lifetime', plan: 'lifetime', contactEmail: 'contact-b@example.invalid' }]);
 await getTestDb().insert(users).values(Object.values(identities).filter(x => x.agencyId).map(x => ({ id: x.uid, agencyId: x.agencyId, role: x.role, email: x.uid + '@example.invalid', isActive: true })));
});
afterEach(async () => {
 vi.unstubAllEnvs(); if (SKIP_IF_NO_DB) return;
 for (const t of ['audit_log', 'idempotency_keys', 'attendance_records', 'employees', 'bank_transactions', 'bank_accounts', 'supplier_payments', 'booking_lines', 'invoices', 'bookings', 'suppliers', 'customers', 'journal_lines', 'journal_entries', 'agency_counters', 'users']) await sql(`DELETE FROM ${t} WHERE agency_id IN ('${a}','${b}')`);
 await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`);
});
afterAll(closeTestDb);
describe.skipIf(SKIP_IF_NO_DB)('UAT27 real route regressions: scoped buyers, concurrency, HR, disbursements and platform state', () => {
 it('lets accountants choose only an active own buyer without exposing statements or enabling customer writes', async () => {
  await getTestDb().insert(customers).values([{ id: a + 'c', agencyId: a, nameAr: 'مشترٍ', nameEn: 'Buyer', openingBalanceHalalas: 1234 }, { id: b + 'c', agencyId: b, nameAr: 'أجنبي' }, { id: a + 'off', agencyId: a, nameAr: 'Disabled', isActive: false }]);
  const list = await check(buyerOptions(req('invoices/customer-options?q=Buyer', undefined, 'accountant')));
  expect(list.customers).toEqual([expect.objectContaining({ id: a + 'c', nameEn: 'Buyer' })]);
  expect(list.customers[0]).not.toHaveProperty('openingBalanceHalalas');
  await check(buyerOptions(req('invoices/customer-options?id=' + b + 'c', undefined, 'accountant')), 404);
  await check(buyerOptions(req('invoices/customer-options?id=' + a + 'off', undefined, 'accountant')), 404);
  await check(buyerOptions(req('invoices/customer-options', undefined, 'viewer')), 403);
  await check(updateCustomer(req('customers/' + a + 'c', { nameEn: 'Unauthorized' }, 'accountant', 'PATCH'), { params: { id: a + 'c' } }), 403);
 });
 it('rejects a stale second tab before it can revert a newer name, then permits reloaded field edits', async () => {
  const [row] = await getTestDb().insert(customers).values({ id: a + 'c', agencyId: a, nameAr: 'عميل', nameEn: 'Old', updatedAt: new Date('2025-01-01') }).returning();
  const old = row!.updatedAt.toISOString();
  const saved = await check(updateCustomer(req('customers/' + a + 'c', { nameEn: 'New', expectedUpdatedAt: old }, 'owner', 'PATCH'), { params: { id: a + 'c' } }));
  const conflict = await check(updateCustomer(req('customers/' + a + 'c', { nameEn: 'Old', phone: '555', expectedUpdatedAt: old }, 'owner', 'PATCH'), { params: { id: a + 'c' } }), 409);
  expect(conflict.code).toBe('customer_version_conflict');
  await check(updateCustomer(req('customers/' + a + 'c', { phone: '555', expectedUpdatedAt: saved.customer.updatedAt }, 'owner', 'PATCH'), { params: { id: a + 'c' } }));
  const [final] = await getTestDb().select().from(customers).where(eq(customers.id, a + 'c'));
  expect(final).toMatchObject({ nameEn: 'New', phone: '555' });
 });
 it('persists expat insurance enrollment, normalizes employee email, rejects concurrent duplicates but allows another agency', async () => {
  const payload = { nameAr: 'وافد', nationalityType: 'expat', hireDate: '2025-01-01', email: ' Test@Example.Invalid ' };
  const made = await check(createEmployee(req('employees', { ...payload, employeeNumber: 'E1' })));
  const [row] = await getTestDb().select().from(employees).where(eq(employees.id, made.id));
  expect(row).toMatchObject({ gosiScheme: 'expat', gosiEnrollmentDate: '2025-01-01', email: 'test@example.invalid' });
  await check(createEmployee(req('employees', { ...payload, employeeNumber: 'E2' })), 409);
  await check(createEmployee(req('employees', { ...payload, employeeNumber: 'E2' }, 'other')));
  const results = await Promise.all([1, 2].map(n => createEmployee(req('employees', { ...payload, email: 'race@example.invalid', employeeNumber: 'R' + n }))));
  expect(results.map(x => x.status).sort()).toEqual([200, 409]);
  await check(updateEmployee(req('employees/' + made.id, { gosiEnrollmentDate: '2025-02-01' }, 'owner', 'PATCH'), { params: { id: made.id } }));
  expect((await getTestDb().select().from(employees).where(eq(employees.id, made.id)))[0]!.gosiEnrollmentDate).toBe('2025-02-01');
  await check(attendance(req('employees/attendance', { employeeId: made.id, date: '2025-02-01', status: 'present' })));
  await check(attendance(req('employees/attendance', { employeeId: made.id, date: '2025-02-01', status: 'present' })), 409);
 });
 it('defaults supplier payment to the remaining 40, rejects silent 41 and preserves cash, then records an explicitly acknowledged advance', async () => {
  await getTestDb().insert(suppliers).values({ id: a + 's', agencyId: a, nameAr: 'مورد', balanceHalalas: 7000 });
  await getTestDb().insert(bookings).values({ id: a + 'bk', agencyId: a, bookingNumber: 'BK-S', serviceType: 'transfer', costPriceHalalas: 7000 });
  await getTestDb().insert(bookingLines).values({ id: a + 'ln', agencyId: a, bookingId: a + 'bk', supplierId: a + 's', serviceType: 'transfer', description: 'نقل', totalCostHalalas: 7000, unitCostHalalas: 7000, quantity: 1 });
  await getTestDb().insert(bankAccounts).values({ id: a + 'cash', agencyId: a, nameAr: 'صندوق', type: 'cash', currency: 'SAR', currentBalanceHalalas: 100000 });
  const base = { supplierId: a + 's', bookingId: a + 'bk', expenseCategory: 'supplier', paymentMethod: 'cash' };
  await check(supplierPay(req('supplier-payments/create', { ...base, amountHalalas: 3000, idempotencyKey: 'partial' })));
  expect(await check(supplierPreview(req('supplier-payments/preview?supplierId=' + a + 's&bookingId=' + a + 'bk')))).toMatchObject({ payableHalalas: 4000, bookingRemainingHalalas: 4000, suggestedHalalas: 4000 });
  await check(supplierPay(req('supplier-payments/create', { ...base, amountHalalas: 4100, idempotencyKey: 'excess' })), 409);
  expect((await getTestDb().select().from(supplierPayments).where(eq(supplierPayments.agencyId, a)))).toHaveLength(1);
  expect((await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id, a + 'cash')))[0]!.currentBalanceHalalas).toBe(97000);
  const intent = { ...base, amountHalalas: 4100, idempotencyKey: 'advance', supplierAdvanceAcknowledgedHalalas: 100 };
  await check(supplierPay(req('supplier-payments/create', intent)));
  await check(supplierPay(req('supplier-payments/create', intent)));
  expect((await getTestDb().select().from(suppliers).where(eq(suppliers.id, a + 's')))[0]!.balanceHalalas).toBe(-100);
  expect((await getTestDb().select().from(bankAccounts).where(eq(bankAccounts.id, a + 'cash')))[0]!.currentBalanceHalalas).toBe(92900);
  const lines = await getTestDb().select().from(journalLines).where(eq(journalLines.agencyId, a));
  expect(lines.reduce((s,x) => s + x.debitHalalas - x.creditHalalas, 0)).toBe(0);
 });
 it('shows own suspended metadata but no business rows, preserves trial plan/end on resume and separates platform privilege', async () => {
  const before = (await getTestDb().select().from(agencies).where(eq(agencies.id, a)))[0]!;
  await check(adminAction(req('admin/action', { agencyId: a, action: 'suspend' }, 'root')));
  await check(listBookings(req('bookings')), 403);
  const portal = await check(accountStatus(req('auth/account-status?agencyId=' + b)));
  expect(portal.agency).toMatchObject({ nameAr: 'وكالة A', subscriptionStatus: 'suspended', plan: 'trial' });
  expect(portal.agency).not.toHaveProperty('email');
  await check(adminAction(req('admin/action', { agencyId: a, action: 'reactivate' }, 'owner')), 403);
  await check(adminAction(req('admin/action', { agencyId: a, action: 'reactivate' }, 'root')));
  const after = (await getTestDb().select().from(agencies).where(eq(agencies.id, a)))[0]!;
  expect(after).toMatchObject({ subscriptionStatus: 'trial', plan: 'trial', subscriptionEndDate: before.subscriptionEndDate, trialEndDate: before.trialEndDate });
  await check(listBookings(req('bookings')));
 });
 it('lets an accountant read their audit scope and gives staff only their own support contact projection', async () => {
  await check(audit(req('audit-log', undefined, 'accountant')));
  await check(audit(req('audit-log', undefined, 'viewer')), 403);
  const support = await check(settings(req('settings?view=support&agencyId=' + b, undefined, 'viewer')));
  expect(support.agency).toEqual({ nameAr: 'وكالة A', nameEn: null, contactEmail: 'contact-a@example.invalid', contactPhone: '111', contactHours: '9–5' });
 });
});
