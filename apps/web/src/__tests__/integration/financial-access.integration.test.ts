import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, users, agencyFeatures, journalEntries, journalLines, bookings as reservations, suppliers as vendors, supplierPayments, bookingLines, invoices } from '@/lib/schema';
import { GET as notificationFeed } from '@/app/api/notifications/route';
import { GET as bookingList } from '@/app/api/bookings/route';
import { GET as bookingDetail } from '@/app/api/bookings/[id]/route';
import { GET as serviceLines } from '@/app/api/bookings/[id]/lines/route';
import { PATCH as changeLine } from '@/app/api/bookings/[id]/lines/[lineId]/route';
import { GET as supplierList } from '@/app/api/suppliers/route';
import { GET as supplierOptions } from '@/app/api/bookings/supplier-options/route';
import { GET as bookingPlan, POST as createBookingPlan, DELETE as cancelBookingPlan } from '@/app/api/bookings/[id]/payment-plan/route';
import { GET as globalSearch } from '@/app/api/search/route';
import { GET as journalById } from '@/app/api/accounting/journal/route';
import { GET as reportAccess } from '@/app/api/reports/access/route';
import { GET as ledgerAccess } from '@/app/api/accounting/trial-balance/access/route';
import { GET as overview } from '@/app/api/reports/dashboard/route';
import { GET as pl } from '@/app/api/reports/pl/route';
import { GET as flow } from '@/app/api/reports/cash-flow/route';
import { GET as equity } from '@/app/api/reports/equity-movement/route';
import { GET as draftStatements } from '@/app/api/reports/financial-statements/route';
import { GET as sheet } from '@/app/api/reports/balance-sheet/route';
import { GET as vat } from '@/app/api/reports/vat-return/route';
import { GET as ar } from '@/app/api/reports/aging/route';
import { GET as ap } from '@/app/api/reports/supplier-aging/route';
import { GET as bookings } from '@/app/api/reports/booking-profitability/route';
import { GET as suppliers } from '@/app/api/reports/supplier-profitability/route';
import { GET as trial } from '@/app/api/accounting/trial-balance/route';

const id = 'access-' + crypto.randomUUID();
let role: string, tokenRole: string, currentAgency: string, disabled: boolean, unavailable: boolean;

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp: () => {} }));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    verifyIdToken: async (token: string) => {
      if (token !== 'fixture') throw Error('invalid');
      return { uid: id, agencyId: id, role: tokenRole };
    },
    getUser: async (uid: string) => {
      if (unavailable || uid !== id) throw Error('lookup unavailable');
      return { uid, disabled, customClaims: { agencyId: currentAgency, role } };
    },
  }),
}));

const year = new Date().getUTCFullYear();
const routes = {
  'reports/dashboard': overview, 'reports/pl': pl, 'reports/cash-flow': flow,
  'reports/balance-sheet': sheet, 'reports/vat-return': vat, 'reports/aging': ar,
  'reports/supplier-aging': ap, 'reports/booking-profitability': bookings,
  'reports/supplier-profitability': suppliers, 'accounting/trial-balance': trial, 'reports/equity-movement': equity,
  'reports/financial-statements': draftStatements,
};
async function matrix(label: string, expected: readonly number[], token = 'fixture') {
  const statuses: number[] = [];
  for (const [path, read] of Object.entries(routes)) {
    const url = 'http://localhost/api/' + path + '?from=' + year + '-01-01&to=' + year + '-12-31&year=' + year;
    const response = await read(new Request(url, { headers: token ? { Authorization: 'Bearer ' + token } : {} }));
    const data = await response.json();
    statuses.push(response.status);
    if (response.status !== 200) expect(Object.keys(data), path).toEqual(['error']);
    else if (read === overview) expect(data.monthly[0].netIncome).toBe(8000);
    else if (read === pl) expect(data.netIncome).toBe(8000);
    else if (read === draftStatements) expect(data.current.income.netIncome).toBe(8000);
  }
  console.log('ACCESS', label, statuses.join(','));
  expect(statuses).toEqual([...expected, expected[3], expected[3]]);
}
const all = (n: number) => Array<number>(10).fill(n);
const denied = all(403);
const accountant = [...Array<number>(7).fill(200), 403, 403, 200];
async function assign(next: string, permissions: string | null) {
  tokenRole = role = next;
  // Invite and role-edit handlers store extended roles as staff.
  await getTestDb().update(users).set({
    role: next === 'admin' ? 'admin' : 'staff', permissions, isActive: true,
  }).where(eq(users.id, id));
}

describe.skipIf(SKIP_IF_NO_DB)('financial report authorization on PostgreSQL', () => {
  beforeAll(async () => {
    const db = getTestDb();
    await db.insert(agencies).values({ id, nameAr: 'اختبار', isVatRegistered: true });
    await db.insert(users).values({ id, agencyId: id, email: id + '@example.invalid' });
    await db.insert(journalEntries).values({ id, agencyId: id, entryNumber: id, date: year + '-01-01',
      isPosted: true, totalDebitHalalas: 8000, totalCreditHalalas: 8000 });
    const shared = { entryId: id, agencyId: id, accountNameAr: 'تجريبي' };
    await db.insert(journalLines).values([
      { ...shared, id: id + 'd', accountCode: '1100', debitHalalas: 8000 },
      { ...shared, id: id + 'c', accountCode: '4100', creditHalalas: 8000 },
    ]);
  });
  beforeEach(async () => {
    currentAgency = id;
    disabled = unavailable = false;
    await assign('accountant', '["accounting","reports"]');
    await getTestDb().update(agencies).set({ subscriptionStatus: 'active', trialEndDate: null }).where(eq(agencies.id, id));
  });
  afterEach(async () => { await getTestDb().delete(agencyFeatures).where(eq(agencyFeatures.agencyId, id)); });
  afterAll(async () => {
    for (const table of ['agency_features', 'invoices', 'booking_lines', 'bookings', 'journal_lines', 'journal_entries', 'users']) {
      await sql("DELETE FROM " + table + " WHERE agency_id='" + id + "'");
    }
    await sql("DELETE FROM agencies WHERE id='" + id + "'");
    await closeTestDb();
  });
  it('keeps supplier names and nested costs out of booking staff responses, including operational updates', async () => {
    const booking = id + '-private-booking', line = id + '-private-line';
    await getTestDb().insert(reservations).values({
      id: booking, agencyId: id, bookingNumber: 'BOOK-23', serviceType: 'flight', totalPriceHalalas: 24000,
      costPriceHalalas: 12000, profitHalalas: 12000, details: { supplierName: 'Hidden vendor', totalCost: 12000, items: [{ cost: 12000, supplierId: 'secret', price: 24000 }] },
    });
    await getTestDb().insert(bookingLines).values({ id: line, agencyId: id, bookingId: booking, serviceType: 'flight', description: 'Flight', totalCostHalalas: 12000, totalPriceExclVatHalalas: 24000, supplierName: 'Hidden vendor' });
    const request = (path: string, body?: object) => new Request('http://localhost/api/' + path, { headers: { Authorization: 'Bearer fixture' }, method: body ? 'PATCH' : 'GET', body: body && JSON.stringify(body) });
    await assign('agent', '["bookings","suppliers","invoices","accounting","reports","supplier_payments"]');
    for (const response of [
      await bookingList(request('bookings')),
      await bookingDetail(request('bookings/' + booking), { params: { id: booking } }),
      await serviceLines(request(`bookings/${booking}/lines`), { params: { id: booking } }),
      await changeLine(request(`bookings/${booking}/lines/${line}`, { operationalStatus: 'confirmed' }), { params: { id: booking, lineId: line } }),
    ]) {
      expect(response.status, await response.clone().text()).toBe(200);
      const text = await response.text();
      expect(text).not.toMatch(/cost|profit|supplier|Hidden vendor|commission/i);
      expect(text).toContain('24000');
    }
    expect((await supplierList(request('suppliers'))).status).toBe(403);
    const operationalOptions = await supplierOptions(request('bookings/supplier-options'));
    expect(operationalOptions.status).toBe(200);
    const optionData = await operationalOptions.json();
    for (const option of optionData.suppliers) expect(Object.keys(option).sort()).toEqual(['id','nameAr','nameEn']);
    expect((await bookingPlan(request(`bookings/${booking}/payment-plan`), { params: { id: booking } })).status).toBe(403);
    await assign('manager', '["bookings"]');
    expect((await createBookingPlan(request(`bookings/${booking}/payment-plan`, {}), { params: { id: booking } })).status).toBe(403);
    expect((await cancelBookingPlan(request(`bookings/${booking}/payment-plan`), { params: { id: booking } })).status).toBe(403);
    await assign('owner', null);
    const own = await bookingDetail(request('bookings/' + booking), { params: { id: booking } });
    expect((await own.json()).booking.costPriceHalalas).toBe(12000);
    await assign('accountant', '["bookings","supplier_payments"]');
    expect((await supplierOptions(request('supplier-payments/supplier-options'))).status).toBe(200);
    expect((await supplierList(request('suppliers'))).status).toBe(403);
    const financial = await bookingDetail(request('bookings/' + booking), { params: { id: booking } });
    expect((await financial.json()).booking.costPriceHalalas).toBe(12000);
  });

  it('omits financial notifications for booking agents even with old stored grants', async () => {
    await getTestDb().insert(invoices).values({ id: id + '-notice', agencyId: id, invoiceNumber: 'INV-NOTICE', issueDate: '2000-01-01', totalHalalas: 5000, status: 'issued' });
    const request = () => new Request('http://localhost/api/notifications', { headers: { Authorization: 'Bearer fixture' } });
    await assign('owner', null);
    const owner = await notificationFeed(request());
    expect(owner.status).toBe(200);
    expect((await owner.json()).notifications).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'overdue_invoice' })]));
    await assign('agent', '["bookings","invoices","accounting","reports"]');
    const agent = await notificationFeed(request());
    expect(agent.status).toBe(200);
    expect((await agent.json()).notifications.some((row: any) => ['overdue_invoice', 'overdue_installment', 'recurring_due'].includes(row.type))).toBe(false);
  });
  it('finds and opens a journal using accounting grants and its own agency scope', async () => {
    const other = 'other-' + crypto.randomUUID();
    const foreignId = other + '-journal';
    const db = getTestDb();
    const request = (path: string) => new Request('http://localhost/api/' + path, {
      headers: { Authorization: 'Bearer fixture' },
    });
    try {
      await db.insert(agencies).values({ id: other, nameAr: 'وكالة أخرى' });
      await db.insert(journalEntries).values({
        id: foreignId, agencyId: other, entryNumber: id, date: year + '-01-01',
        isPosted: false, totalDebitHalalas: 0, totalCreditHalalas: 0,
      });
      const search = () => globalSearch(request('search?q=' + encodeURIComponent(id)));
      const open = (entryId: string) => journalById(request('accounting/journal?lines=1&id=' + encodeURIComponent(entryId)));
      const found = await search();
      expect(found.status).toBe(200);
      expect((await found.json()).results).toEqual([
        expect.objectContaining({ id, number: id, section: 'accounting' }),
      ]);
      expect((await (await open(id)).json()).entries).toEqual([
        expect.objectContaining({ id, lines: expect.arrayContaining([expect.objectContaining({ accountCode: '4100' })]) }),
      ]);
      expect((await (await open(foreignId)).json()).entries).toEqual([]);

      await assign('agent', '["bookings"]');
      expect((await (await search()).json()).results).toEqual([]);
      expect((await open(id)).status).toBe(403);
    } finally {
      await db.delete(journalEntries).where(eq(journalEntries.id, foreignId));
      await db.delete(agencies).where(eq(agencies.id, other));
    }
  });

  it('counts same-priced bookings once each and excludes an inconsistent cross-agency link', async () => {
    await assign('manager', null);
    const other = 'other-' + crypto.randomUUID();
    const db = getTestDb();
    try {
      await db.insert(agencies).values({ id: other, nameAr: 'اختبار' });
      await db.insert(vendors).values({ id, agencyId: id, nameAr: 'مورد' });
      for (const key of [id, id + '2', other]) {
        await db.insert(reservations).values({
          id: key, bookingNumber: key, agencyId: key === other ? other : id,
          serviceType: 'hotel', totalPriceHalalas: key === other ? 99999 : 8000,
        });
      }
      for (const [i, bookingId] of [id, id, id + '2', other].entries()) {
        await db.insert(supplierPayments).values({
          id: id + 'pay' + i, agencyId: id, bookingId, supplierId: id, supplierName: 'A',
          date: year + '-01-01', method: 'cash', amountHalalas: 100,
        });
      }
      const response = await suppliers(new Request('http://localhost/api/reports/supplier-profitability' +
        '?from=' + year + '-01-01&to=' + year + '-12-31', { headers: { Authorization: 'Bearer fixture' } }));
      expect(response.status).toBe(200);
      const data = await response.json();
      expect(data.rows).toMatchObject([{ bookingCount: 2, totalRevenue: 16000, totalCost: 400 }]);
      expect(data.totals.totalRevenue).toBe(16000);
    } finally {
      await sql("DELETE FROM supplier_payments WHERE agency_id='" + id + "'");
      await sql("DELETE FROM suppliers WHERE agency_id='" + id + "'");
      await sql("DELETE FROM bookings WHERE agency_id IN ('" + id + "','" + other + "')");
      await sql("DELETE FROM agencies WHERE id='" + other + "'");
    }
  });

  for (const [name, permissions, expected] of [
    ['owner', '[]', all(200)], ['admin', '[]', all(200)], ['manager', null, all(200)],
    ['accountant', null, accountant], ['agent', '["reports","accounting"]', denied],
    ['viewer', null, denied], ['staff', '[]', denied], ['staff', '["reports","accounting"]', denied],
    ['manager', '[]', denied], ['accountant', '[]', denied], ['accountant', 'invalid', denied],
    ['accountant', '["reports"]', [...accountant.slice(0, 9), 403]],
    ['accountant', '["accounting"]', [...denied.slice(0, 9), 200]],
  ] as const) {
    it(name + ' grants ' + permissions, async () => {
      await assign(name, permissions);
      await matrix(name + '/' + permissions, expected);
    });
  }
  for (const featureKey of ['reports', 'financial_reports']) {
    it('respects ' + featureKey + ' revocation for admins too', async () => {
      await assign('admin', null);
      await getTestDb().insert(agencyFeatures).values({ id, agencyId: id, featureKey, overrideType: 'revoke', enabledBy: 'qa' });
      await matrix('revoked-' + featureKey, denied);
    });
  }
  for (const status of ['suspended', 'expired', 'past_due', 'cancelled']) {
    it('blocks ' + status, async () => {
      await getTestDb().update(agencies).set({ subscriptionStatus: status }).where(eq(agencies.id, id));
      await matrix(status, denied);
    });
  }
  it('checks trial expiry even before the subscription status changes', async () => {
    await assign('manager', null);
    for (const [status, days, expected] of [
      ['trial', 1, all(200)], ['trial', -1, denied], ['active', -1, all(200)],
    ] as const) {
      await getTestDb().update(agencies).set({
        subscriptionStatus: status, trialEndDate: new Date(Date.now() + days * 86_400_000),
      }).where(eq(agencies.id, id));
      await matrix(status + '/trial-days/' + days, expected);
    }
  });
  it('honors a changed permission without a new token', async () => {
    await matrix('before-grant-change', accountant);
    await getTestDb().update(users).set({ permissions: '[]' }).where(eq(users.id, id));
    await matrix('after-grant-change', denied);
  });
  it('blocks an inactive database user', async () => {
    await getTestDb().update(users).set({ isActive: false }).where(eq(users.id, id));
    await matrix('inactive', denied);
  });
  it('blocks a demoted session until refresh', async () => {
    tokenRole = 'manager'; role = 'staff';
    await matrix('demoted', denied);
  });
  it('blocks a changed agency', async () => {
    currentAgency = 'other';
    await matrix('changed-agency', denied);
  });
  it('blocks a disabled identity', async () => { disabled = true; await matrix('disabled', denied); });
  it('returns no report if identity lookup fails', async () => { unavailable = true; await matrix('unavailable', all(503)); });
  it('rejects missing or invalid authentication', async () => {
    await matrix('missing', all(401), '');
    await matrix('invalid', all(401), 'invalid');
  });

  async function output(scope: string, expected: number, accounting = false) {
    const path = accounting ? 'accounting/trial-balance/access' : 'reports/access';
    const read = accounting ? ledgerAccess : reportAccess;
    const res = await read(new Request('http://localhost/api/' + path + '?scope=' + scope,
      { headers: { Authorization: 'Bearer fixture' } }));
    expect(res.status).toBe(expected);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const data = await res.json();
    if (expected === 200) expect(data).toEqual({ uid: id, agencyId: id, role });
    else expect(Object.keys(data)).toEqual(['error']);
  }

  it('checks report and accounting grants separately for output', async () => {
    await assign('manager', '["reports"]');
    await output('manager', 200);
    await output('trial', 403);
    await output('ledger', 403, true);
    await assign('manager', '["accounting"]');
    await output('standard', 403);
    await output('trial', 403);
    await output('ledger', 200, true);
  });
  it('keeps ordinary output available to an accountant after refusing management output', async () => {
    await output('manager', 403);
    await output('standard', 200);
    await output('trial', 200);
    await output('ledger', 200, true);
  });
  it('rejects a scope on the wrong route or an unknown scope', async () => {
    await output('ledger', 400);
    await output('standard', 400, true);
    await output('other', 400);
  });
  it('rechecks identity and withdrawals at output time', async () => {
    await output('standard', 200);
    await assign('accountant', '[]');
    await output('standard', 403);
    await assign('manager', null);
    currentAgency = 'other';
    await output('manager', 403);
    currentAgency = id;
    disabled = true;
    await output('trial', 403);
    disabled = false;
    unavailable = true;
    await output('ledger', 503, true);
  });
  it('blocks output from both pages for revoked agencies', async () => {
    await assign('owner', null);
    await getTestDb().insert(agencyFeatures).values({ id, agencyId: id, featureKey: 'financial_reports',
      overrideType: 'revoke', enabledBy: 'qa' });
    await output('standard', 403);
    await output('ledger', 403, true);
  });
});
