import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, invoices, payments, journalEntries, journalLines } from '@/lib/schema';
import { deliveryFetch } from '@/lib/confirm-delivery';
import { POST as record } from '@/app/api/payments/record/route';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({ ...await load<typeof import('@/lib/api-auth')>(), verifyAuth: async () => ({ uid: 'synthetic-operator', agencyId: agency, role, permissions: null }) }));
vi.mock('@/lib/feature-access', () => ({ requireFeature: vi.fn().mockResolvedValue(undefined) }));
let agency: string, invoiceId: string, role: string;
const request = (body: object, protocol: string, generation?: string) => new Request('http://localhost/api/payments/record', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Masarat-Delivery': protocol, ...(generation ? { 'X-Masarat-Generation': generation } : {}) }, body: JSON.stringify(body) });
describe.skipIf(SKIP_IF_NO_DB)('UAT-37 isolated commit-before-response recovery', () => {
  beforeEach(async () => {
    agency = 'uat37-' + crypto.randomUUID(); invoiceId = agency + '-invoice'; role = 'accountant';
    await getTestDb().insert(agencies).values({ id: agency, nameAr: 'وكالة اصطناعية معزولة' });
    await getTestDb().insert(invoices).values({ id: invoiceId, agencyId: agency, invoiceNumber: 'INV-SYNTHETIC-37', issueDate: '2026-12-29', type: '388', subtotalHalalas: 1000, totalHalalas: 1000 });
  });
  afterEach(async () => { vi.unstubAllGlobals(); await sql(`DELETE FROM agencies WHERE id='${agency}'`); });
  afterAll(closeTestDb);
  it('loses the client response after real commit, then recovers one payment and one balanced journal on explicit retries', async () => {
    const body = { invoiceId, amountHalalas: 400, paymentMethod: 'cash', reference: 'SYNTHETIC-LOST-RESPONSE', idempotencyKey: 'same-open-form-key' };
    let dropResponse = true;
    vi.stubGlobal('fetch', vi.fn(async (_path: string, options: RequestInit) => {
      const response = await record(new Request('http://localhost/api/payments/record', options));
      if (new Headers(options.headers).get('X-Masarat-Delivery') === 'v2' && response.ok && dropResponse) {
        dropResponse = false;
        // The real route has committed before the client transport rejects.
        throw new TypeError('Simulated response lost after commit');
      }
      return response;
    }));
    const options = { method: 'POST', body: JSON.stringify(body) };
    await expect(deliveryFetch('/api/payments/record', options)).rejects.toThrow('after commit');
    const committed = (await getTestDb().select().from(payments).where(eq(payments.agencyId, agency)))[0]!;
    const retries = await Promise.all([deliveryFetch('/api/payments/record', options), deliveryFetch('/api/payments/record', options)]);
    for (const response of retries) { expect(response.status).toBe(200); const recovered = await response.json(); expect(recovered.paymentId).toBe(committed.id); }
    expect(await getTestDb().select().from(payments).where(eq(payments.agencyId, agency))).toHaveLength(1);
    const entries = await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agency)); expect(entries).toHaveLength(1);
    const lines = await getTestDb().select().from(journalLines).where(eq(journalLines.agencyId, agency));
    expect(lines.reduce((sum, line) => sum + line.debitHalalas, 0)).toBe(400);
    expect(lines.reduce((sum, line) => sum + line.creditHalalas, 0)).toBe(400);
    expect((await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId)))[0]!.paidHalalas).toBe(400);
  });
  it('rejects a role removed before submission without payment, journal or balance movement', async () => {
    role = 'agent'; const response = await record(request({ invoiceId, amountHalalas: 100, paymentMethod: 'cash', idempotencyKey: 'denied' }, 'v2', 'b'.repeat(64)));
    expect(response.status).toBe(403);
    expect(await getTestDb().select().from(payments).where(eq(payments.agencyId, agency))).toHaveLength(0);
    expect(await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId, agency))).toHaveLength(0);
    expect((await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId)))[0]!.paidHalalas).toBe(0);
  });
});
