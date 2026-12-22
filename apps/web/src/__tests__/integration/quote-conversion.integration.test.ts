import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { agencies, bookingLines, customers, invoices, quotes, type NewQuote } from '@/lib/schema';
import { bookingSaleAmounts } from '@/lib/booking-voucher';
import { POST as createQuote } from '@/app/api/quotes/route';
import { PATCH as updateQuote } from '@/app/api/quotes/[id]/route';
import { POST as convertQuote } from '@/app/api/quotes/[id]/convert/route';
import { GET as readBooking } from '@/app/api/bookings/[id]/route';
import { POST as issueInvoice } from '@/app/api/invoices/create/route';
import { GET as readCustomer } from '@/app/api/customers/[id]/route';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB, sql } from './test-db';

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api-auth')>(),
  verifyAuth: async (request: Request) => ({
    uid: 'quote-test-user', agencyId: request.headers.get('X-Test-Agency') ?? agencyId,
    role: 'owner', permissions: null,
  }),
}));
vi.mock('@/lib/zatca-einvoice', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/zatca-einvoice')>(),
  submitInvoiceToZatca: vi.fn().mockResolvedValue({ status: 'skipped' }),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ success: true }),
  getClientIp: () => '127.0.0.1',
  rateLimitHeaders: () => ({}),
}));

const agencyId = `quote-test-${crypto.randomUUID()}`;
const otherAgencyId = `${agencyId}-other`;
const customerId = `${agencyId}-customer`;
const secondCustomerId = `${agencyId}-second`;
const externalCustomerId = `${otherAgencyId}-customer`;

function request(path: string, method = 'GET', body?: object, agency = agencyId) {
  return new Request(`http://localhost/api/${path}`, {
    method, headers: { 'X-Test-Agency': agency }, body: body && JSON.stringify(body),
  });
}

function convert(id: string, selectedId?: string, agency = agencyId) {
  return convertQuote(request(`quotes/${id}/convert`, 'POST', selectedId ? { customerId: selectedId } : undefined, agency),
    { params: { id } });
}

async function insertQuote(fields: Partial<NewQuote> = {}) {
  const id = crypto.randomUUID();
  await getTestDb().insert(quotes).values({
    id, agencyId, quoteNumber: `QT-${id}`, status: 'accepted', customerId,
    customerName: 'Quote buyer', totalHalalas: 46_000, ...fields,
  });
  return id;
}

describe.skipIf(SKIP_IF_NO_DB)('quote conversion on PostgreSQL', () => {
  beforeAll(async () => {
    await getTestDb().insert(agencies).values([
      { id: agencyId, nameAr: 'وكالة اختبار', isVatRegistered: true, vatRate: 15, vatNumber: '300000000000003' },
      { id: otherAgencyId, nameAr: 'وكالة أخرى' },
    ]);
    await getTestDb().insert(customers).values([
      { id: customerId, agencyId, nameAr: 'العميل الأول', phone: '050 000 0000' },
      { id: secondCustomerId, agencyId, nameAr: 'العميل الثاني', email: ' Second@Example.com ' },
      { id: externalCustomerId, agencyId: otherAgencyId, nameAr: 'عميل وكالة أخرى', phone: '0500000000' },
    ]);
  });

  afterAll(async () => {
    try {
      for (const table of ['audit_log', 'idempotency_keys', 'quotes', 'invoices', 'journal_lines', 'journal_entries', 'bookings']) {
        await sql(`DELETE FROM ${table} WHERE agency_id IN ('${agencyId}', '${otherAgencyId}')`);
      }
      await sql(`DELETE FROM agencies WHERE id IN ('${agencyId}', '${otherAgencyId}')`);
    } finally {
      await closeTestDb();
    }
  });

  it.each([
    [40_000, 6_000, 46_000],
    [42_000, 6_300, 48_300],
  ])('carries %i subtotal and %i VAT through booking, invoice and customer statement', async (base, vat, total) => {
    const created = await createQuote(request('quotes', 'POST', {
      customerNameAr: 'العميل الأول', customerPhone: '050-000-0000',
      items: [{ serviceType: 'hotel', quantity: 2, unitPriceSAR: base / 200, costHalalas: 10_000 }],
      subtotalHalalas: base, vatHalalas: vat, grandTotalHalalas: total,
    }));
    expect(created.status).toBe(200);
    const { id } = await created.json();
    const status = (value: string) => updateQuote(request(`quotes/${id}`, 'PATCH', { status: value }), { params: { id } });
    expect((await status('sent')).status).toBe(200);
    expect((await status('accepted')).status).toBe(200);

    const converted = await convert(id);
    expect(converted.status).toBe(200);
    const { bookingId } = await converted.json();
    const [quote] = await getTestDb().select().from(quotes).where(eq(quotes.id, id));
    expect(quote).toMatchObject({ status: 'converted', convertedToBookingId: bookingId, customerId, totalHalalas: total });
    expect((await status('accepted')).status).toBe(422);

    const bookingResponse = await readBooking(request(`bookings/${bookingId}`), { params: { id: bookingId } });
    const { booking } = await bookingResponse.json();
    expect(booking).toMatchObject({ customerId, status: 'confirmed', costPriceHalalas: 10_000, profitHalalas: base - 10_000 });
    expect(bookingSaleAmounts(booking)).toEqual({ sellingHalalas: base, vatHalalas: vat, totalHalalas: total });
    const [line] = await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId, bookingId));
    expect(line).toMatchObject({
      totalPriceExclVatHalalas: base, vatHalalas: vat, vatRateBps: 1500, vatCategory: 'S',
      revenueModel: 'principal', status: 'active', isLegacy: false,
    });

    const issued = await issueInvoice(request('invoices/create', 'POST', { bookingId }));
    expect(issued.status).toBe(200);
    const { invoiceId } = await issued.json();
    const [invoice] = await getTestDb().select().from(invoices).where(eq(invoices.id, invoiceId));
    expect(invoice).toMatchObject({ bookingId, customerId, subtotalHalalas: base, vatHalalas: vat, totalHalalas: total });
    const statement = await readCustomer(request(`customers/${customerId}`), { params: { id: customerId } });
    expect(await statement.json()).toMatchObject({
      recentBookings: expect.arrayContaining([expect.objectContaining({ id: bookingId, status: 'completed', totalPriceHalalas: total })]),
      recentInvoices: expect.arrayContaining([expect.objectContaining({ id: invoiceId, totalHalalas: total })]),
    });
  });

  it('converts a gross-only approved quote once when requests race', async () => {
    const id = await insertQuote({ status: 'approved', items: null });
    const results = await Promise.all([convert(id), convert(id)]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    const { bookingId } = await results.find(result => result.ok)!.json();
    const lines = await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId, bookingId));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      serviceType: 'custom', totalPriceExclVatHalalas: 40_000, vatHalalas: 6_000, vatRateBps: 1500,
    });
  });

  it('preserves zero tax for an unregistered agency and accepts the sent status', async () => {
    const id = await insertQuote({
      agencyId: otherAgencyId, status: 'sent', customerId: externalCustomerId,
      subtotalHalalas: 46_000, vatHalalas: 0,
    });
    const converted = await convert(id, undefined, otherAgencyId);
    expect(converted.status).toBe(200);
    const { bookingId } = await converted.json();
    const [line] = await getTestDb().select().from(bookingLines).where(eq(bookingLines.bookingId, bookingId));
    expect(line).toMatchObject({ totalPriceExclVatHalalas: 46_000, vatHalalas: 0, vatCategory: 'O', vatRateBps: 0 });
  });

  it('requires a deliberate choice when contacts match different customers and rejects a foreign ID', async () => {
    const id = await insertQuote({ customerId: null, customerPhone: '0500000000', customerEmail: 'second@example.com' });
    const ambiguous = await convert(id);
    expect(ambiguous.status).toBe(422);
    expect(await ambiguous.json()).toMatchObject({ code: 'QUOTE_CUSTOMER_REQUIRED' });
    expect((await convert(id, externalCustomerId)).status).toBe(422);
    expect(await getTestDb().select().from(quotes).where(eq(quotes.id, id))).toMatchObject([
      { status: 'accepted', customerId: null, convertedToBookingId: null },
    ]);
    const selected = await convert(id, secondCustomerId);
    expect(selected.status).toBe(200);
    const { bookingId } = await selected.json();
    const detail = await readBooking(request(`bookings/${bookingId}`), { params: { id: bookingId } });
    expect(await detail.json()).toMatchObject({ booking: { customerId: secondCustomerId, customerNameAr: 'العميل الثاني' } });
  });

  it('requests a customer for an older quote that only stored a name', async () => {
    const id = await insertQuote({ customerId: null });
    const response = await convert(id);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'QUOTE_CUSTOMER_REQUIRED' });
  });

  it('rejects a stored VAT split that the invoice contract cannot use', async () => {
    const id = await insertQuote({ subtotalHalalas: 40_000, vatHalalas: 8_000, totalHalalas: 48_000 });
    expect((await convert(id)).status).toBe(422);
    expect(await getTestDb().select().from(quotes).where(eq(quotes.id, id))).toMatchObject([
      { status: 'accepted', convertedToBookingId: null, vatHalalas: 8_000, totalHalalas: 48_000 },
    ]);
  });

  it('rejects accepting and converting an expired quote, while allowing its last valid Riyadh day', async () => {
    const expired = await insertQuote({ status: 'sent', validUntil: '2000-01-01' });
    const accepted = await updateQuote(request(`quotes/${expired}`, 'PATCH', { status: 'accepted' }), { params: { id: expired } });
    expect(accepted.status).toBe(422);
    expect((await convert(expired)).status).toBe(422);
    const { todayIsoDate } = await import('@/lib/report-dates');
    const current = await insertQuote({ status: 'sent', validUntil: todayIsoDate() });
    expect((await updateQuote(request(`quotes/${current}`, 'PATCH', { status: 'accepted' }), { params: { id: current } })).status).toBe(200);
    expect((await convert(current)).status).toBe(200);
  });
});
