import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, bookings, invoices, payments } from '@/lib/schema';
import { GET } from '@/app/api/invoices/[id]/route';
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({ ...await load<typeof import('@/lib/api-auth')>(), verifyAuth: async () => ({ agencyId: a, uid: 'synthetic-accountant', role: 'accountant' }) }));
let a: string, b: string, invoice: string, ownBooking: string, foreignBooking: string;
const read = (id: string) => GET(new Request('http://localhost/api/invoices/' + id), { params: { id } });
describe.skipIf(SKIP_IF_NO_DB)('invoice display metadata preserves tenant and financial boundaries', () => {
  beforeEach(async () => {
    const db = getTestDb(); a = 'uat33-a-' + crypto.randomUUID(); b = 'uat33-b-' + crypto.randomUUID(); invoice = a + '-invoice'; ownBooking = a + '-booking'; foreignBooking = b + '-booking';
    await db.insert(agencies).values([{ id: a, nameAr: 'وكالة اصطناعية A' }, { id: b, nameAr: 'وكالة اصطناعية B' }]);
    await db.insert(bookings).values([{ id: ownBooking, agencyId: a, bookingNumber: 'BK-TEST-A', serviceType: 'hotel' }, { id: foreignBooking, agencyId: b, bookingNumber: 'BK-PRIVATE-B', serviceType: 'hotel' }]);
    await db.insert(invoices).values([{ id: invoice, agencyId: a, bookingId: ownBooking, invoiceNumber: 'INV-A', issueDate: '2026-12-23', totalHalalas: 1000, paidHalalas: 200 }, { id: a + '-corrupt', agencyId: a, bookingId: foreignBooking, invoiceNumber: 'INV-CORRUPT', issueDate: '2026-12-23' }, { id: b + '-invoice', agencyId: b, bookingId: foreignBooking, invoiceNumber: 'INV-PRIVATE-B', issueDate: '2026-12-23' }]);
    await db.insert(payments).values([{ id: a + '-p', agencyId: a, invoiceId: invoice, amountHalalas: 500, method: 'cash', date: '2026-12-23' }, { id: a + '-r', agencyId: a, invoiceId: invoice, amountHalalas: -300, method: 'cash', date: '2026-12-23' }, { id: b + '-r', agencyId: b, invoiceId: invoice, amountHalalas: -9999, method: 'cash', date: '2026-12-23' }]);
  });
  afterEach(async () => { await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`); });
  afterAll(closeTestDb);
  it('returns the business booking reference and own negative-payment total without changing the invoice', async () => {
    const before = await getTestDb().select().from(invoices).where(eq(invoices.id, invoice));
    const response = await read(invoice); expect(response.status).toBe(200); const data = await response.json();
    expect(data.invoice).toMatchObject({ bookingNumber: 'BK-TEST-A', refundedHalalas: 300, totalHalalas: 1000, paidHalalas: 200 });
    expect(await getTestDb().select().from(invoices).where(eq(invoices.id, invoice))).toEqual(before);
  });
  it('never exposes another agency invoice or its metadata', async () => { const response = await read(b + '-invoice'); expect(response.status).toBe(404); expect(JSON.stringify(await response.json())).not.toContain('PRIVATE'); });
  it('does not resolve a corrupt cross-agency booking link', async () => {
    const data = await (await read(a + '-corrupt')).json(); expect(data.invoice.bookingNumber).toBeNull(); expect(data.invoice.refundedHalalas).toBe(0);
  });
});
