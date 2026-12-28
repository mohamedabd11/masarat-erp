import { beforeEach, describe, expect, it, vi } from 'vitest';

// These fixtures model an agency without configured treasury accounts.
// Real account selection and posting run in treasury-cycle.integration.test.ts.
vi.mock('@/lib/treasury', () => ({
  treasuryAccount: vi.fn().mockResolvedValue(null),
  moveFunds: vi.fn().mockResolvedValue(undefined),
  reverseFunds: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => data,
    }),
  },
}));

const {
  ApiAuthError,
  BusinessError,
  mockVerifyAuth,
  mockAssertRole,
  mockAssertPeriodOpen,
  mockTx,
  updateCalls,
  insertCalls,
  selectResults,
  invoiceUpdateResult,
} = vi.hoisted(() => {
  class ApiAuthError extends Error {
    status: number;
    constructor(message: string, status: number) { super(message); this.status = status; }
  }
  class BusinessError extends Error {
    status: number;
    constructor(message: string, status = 400) { super(message); this.status = status; }
  }

  const selectResults: unknown[][] = [];
  const updateCalls: Array<{ table: unknown; values?: Record<string, unknown> }> = [];
  const insertCalls: Array<{ table: unknown; values?: Record<string, unknown> }> = [];
  const invoiceUpdateResult = { value: [{ status: 'refunded', recognizedAt: null, originalEntry: 'journal-original', total: 100_000, net: 100_000, tax: 0, credited: 90_000, cancelled: 100_000 }] };

  const thenable = (rows: unknown[]) => {
    const promise = Promise.resolve(rows);
    const chain: Record<string, unknown> = {};
    for (const method of ['from', 'where', 'limit', 'orderBy', 'offset']) {
      chain[method] = vi.fn().mockReturnValue(chain);
    }
    chain['then'] = promise.then.bind(promise);
    chain['catch'] = promise.catch.bind(promise);
    return chain;
  };

  const mockTx = {
    select: vi.fn(() => thenable(selectResults.shift() ?? [])),
    insert: vi.fn((table: unknown) => {
      const call: { table: unknown; values?: Record<string, unknown> } = { table };
      insertCalls.push(call);
      const chain = thenable([]);
      chain['values'] = vi.fn((values: Record<string, unknown>) => {
        call.values = values;
        return chain;
      });
      chain['onConflictDoNothing'] = vi.fn().mockReturnValue(chain);
      chain['onConflictDoUpdate'] = vi.fn().mockReturnValue(chain);
      chain['returning'] = vi.fn().mockReturnValue(chain);
      return chain;
    }),
    update: vi.fn((table: unknown) => {
      const call: { table: unknown; values?: Record<string, unknown> } = { table };
      const index = updateCalls.push(call) - 1;
      const chain = thenable(index === 0 ? invoiceUpdateResult.value : []);
      chain['set'] = vi.fn((values: Record<string, unknown>) => {
        call.values = values;
        return chain;
      });
      chain['where'] = vi.fn().mockReturnValue(chain);
      chain['returning'] = vi.fn().mockReturnValue(chain);
      return chain;
    }),
  };

  return {
    ApiAuthError,
    BusinessError,
    mockVerifyAuth: vi.fn(),
    mockAssertRole: vi.fn(),
    mockAssertPeriodOpen: vi.fn(),
    mockTx,
    updateCalls,
    insertCalls,
    selectResults,
    invoiceUpdateResult,
  };
});

vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mockVerifyAuth,
  assertRole: mockAssertRole,
  ApiAuthError,
  BusinessError,
  ROLES_ACCOUNTANT_UP: ['owner', 'admin', 'manager', 'accountant'],
}));

vi.mock('@/lib/period-lock', () => ({ assertPeriodOpen: mockAssertPeriodOpen }));
vi.mock('@/lib/invoice-counter', () => ({
  getNextInvoiceNumber: vi.fn().mockResolvedValue('CN-2026-000001'),
  getNextJournalNumber: vi.fn().mockResolvedValue('JE-2026-000001'),
}));
vi.mock('@/lib/post-once', () => ({
  postOnce: async (
    _agency: string, _operation: string, _body: unknown,
    post: (tx: typeof mockTx, hash: string) => Promise<unknown>, _context: unknown,
    restore: (tx: typeof mockTx, hash: string) => Promise<{ result: unknown } | undefined>,
  ) => {
    const prior = await restore(mockTx, 'fixture-hash');
    if (prior) return { ...prior, replayed: true };
    return { result: await post(mockTx, 'fixture-hash'), replayed: false };
  },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => ({})), ne: vi.fn(() => ({})), inArray: vi.fn(() => ({})),
  and: vi.fn((...conditions: unknown[]) => ({ conditions })),
  sql: Object.assign(vi.fn(() => ({})), { raw: vi.fn() }),
}));

const tables = vi.hoisted(() => ({
  invoices: {
    name: 'invoices', id: 'id', agencyId: 'agencyId', status: 'status',
    paidHalalas: 'paidHalalas', creditedHalalas: 'creditedHalalas',
    cancelledHalalas: 'cancelledHalalas', totalHalalas: 'totalHalalas',
  },
  bookings: { name: 'bookings', id: 'id', agencyId: 'agencyId', paidHalalas: 'paidHalalas' },
  payments: { name: 'payments' },
  journalEntries: { name: 'journalEntries' },
  journalLines: { name: 'journalLines', entryId: 'entryId', accountCode: 'accountCode', accountNameAr: 'accountNameAr', accountNameEn: 'accountNameEn', debitHalalas: 'debitHalalas', creditHalalas: 'creditHalalas' },
  bookingLines: { name: 'bookingLines', bookingId: 'bookingId', agencyId: 'agencyId', status: 'status' },
  suppliers: { name: 'suppliers', id: 'id', agencyId: 'agencyId', balanceHalalas: 'balanceHalalas' },
  paymentPlans: { name: 'paymentPlans', bookingId: 'bookingId', agencyId: 'agencyId', status: 'status' },
}));

vi.mock('@/lib/schema', () => ({...tables, auditLog: {_name:'auditLog',table:'auditLog'}}));
vi.mock('@/lib/db', () => ({
  db: { transaction: vi.fn((fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)) },
}));

import { POST } from '@/app/api/refunds/process/route';

const user = { uid: 'user-1', agencyId: 'agency-1', role: 'accountant' };

function request(body: Record<string, unknown>) {
  return new Request('http://localhost/api/refunds/process', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function queueScenario(withPriorNote = false) {
  selectResults.push(
    [], // No previously posted refund for the claimed key.
    [{
      id: 'invoice-1', agencyId: 'agency-1', bookingId: 'booking-1',
      invoiceNumber: 'INV-2026-000001', type: '388', status: 'paid',
      subtotalHalalas: 100_000, vatHalalas: 0, totalHalalas: 100_000,
      paidHalalas: 100_000, creditedHalalas: 0, cancelledHalalas: 0,
      items: null, isEInvoice: false, journalEntryId: 'journal-original',
      sellerNameAr: 'وكالة اختبار', buyerNameAr: 'عميل اختبار',
      customerId: null,
    }],
    [{ id: 'booking-1', agencyId: 'agency-1', status: 'confirmed', paidHalalas: 100_000, costPriceHalalas: 0, details: { revenueModel: 'principal' } }],
    [],
    [
      { accountCode: '1120', accountNameAr: 'العملاء', accountNameEn: 'AR', debitHalalas: 100_000, creditHalalas: 0 },
      { accountCode: '4100', accountNameAr: 'الإيراد', accountNameEn: 'Revenue', debitHalalas: 0, creditHalalas: 100_000 },
    ],
  );
  if (!withPriorNote) selectResults.push([], [
    { id: 'journal-original', doc: 'invoice-1', source: 'invoice', debit: 100_000, credit: 100_000 },
  ]);
}

describe('POST /api/refunds/process — actual route lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectResults.length = 0;
    updateCalls.length = 0;
    insertCalls.length = 0;
    invoiceUpdateResult.value = [{ status: 'refunded', recognizedAt: null, originalEntry: 'journal-original', total: 100_000, net: 100_000, tax: 0, credited: 90_000, cancelled: 100_000 }];
    mockVerifyAuth.mockResolvedValue(user);
    mockAssertRole.mockReturnValue(undefined);
    mockAssertPeriodOpen.mockResolvedValue(undefined);
  });

  it('refuses recovery when the permanent note has no verifiable issuer', async () => {
    selectResults.push([{ id: 'prior', creator: null, type: '381', original: 'invoice-1', digest: 'fixture-hash' }]);
    const response = await POST(request({
      bookingId: 'booking-1', originalInvoiceId: 'invoice-1', idempotencyKey: 'missing-owner',
      refundAmountHalalas: 1_000, cancellationFeeHalalas: 0, reason: 'استرداد',
    }));
    expect(response.status).toBe(409);
    expect(Object.keys(await response.json())).toEqual(['error']);
    expect(insertCalls).toHaveLength(0);
    expect(updateCalls).toHaveLength(0);
  });

  it('keeps the declared fee collected and closes the invoice without a false receivable', async () => {
    queueScenario();

    const response = await POST(request({
      bookingId: 'booking-1',
      originalInvoiceId: 'invoice-1',
      refundAmountHalalas: 90_000,
      cancellationFeeHalalas: 10_000,
      cancelledTotalHalalas: 100_000,
      reason: 'إلغاء كامل مع رسوم معلنة',
      idempotencyKey: 'refund-route-test-1',
    }));

    expect(response.status).toBe(200);
    // The integration suite checks the amounts computed by PostgreSQL.
    expect(updateCalls[0]?.table).toBe(tables.invoices);

    const creditNote = insertCalls.find(call => call.table === tables.invoices)?.values;
    expect(creditNote).toMatchObject({ type: '381', totalHalalas: 90_000, paidHalalas: 90_000 });
    const refundPayment = insertCalls.find(call => call.table === tables.payments)?.values;
    expect(refundPayment).toMatchObject({ amountHalalas: -90_000, invoiceId: 'invoice-1' });

    expect(updateCalls.find(call => call.table === tables.bookings)?.values).toMatchObject({ status: 'cancelled', paidHalalas: 0 });
    expect(updateCalls.find(call => call.table === tables.bookingLines)?.values).toMatchObject({ status: 'cancelled' });
    expect(updateCalls.find(call => call.table === tables.paymentPlans)?.values).toMatchObject({ status: 'cancelled' });
  });

  it('uses the returned invoice status to close the booking even if the initial read was stale', async () => {
    queueScenario(true);
    invoiceUpdateResult.value[0]!.credited = 100_000;
    selectResults.push(
      [{ id: 'prior', entry: 'prior-je', net: 30_000, total: 30_000, tax: 0 }],
      [{ id: 'journal-original', doc: 'invoice-1', source: 'invoice', debit: 100_000, credit: 100_000 },
       { id: 'prior-je', doc: 'prior', debit: 30_000, credit: 30_000 }],
      [{ entry: 'prior-je', code: '4100', dr: 30_000, cr: 0 },
       { entry: 'prior-je', code: '1110', dr: 0, cr: 30_000 }],
    );
    const response = await POST(request({
      bookingId: 'booking-1', originalInvoiceId: 'invoice-1', idempotencyKey: 'refund-route',
      refundAmountHalalas: 70_000, cancellationFeeHalalas: 0,
      cancelledTotalHalalas: 70_000, reason: 'إكمال الإلغاء',
    }));

    expect(response.status).toBe(200);
    expect(updateCalls.find(call => call.table === tables.bookings)?.values)
      .toMatchObject({ paidHalalas: 0, status: 'cancelled' });
    expect(updateCalls.find(call => call.table === tables.paymentPlans)?.values)
      .toMatchObject({ status: 'cancelled' });
  });

  it('returns a conflict when a concurrent refund already consumed the invoice balance', async () => {
    queueScenario();
    invoiceUpdateResult.value = [];
    const response = await POST(request({
      bookingId: 'booking-1', originalInvoiceId: 'invoice-1', idempotencyKey: 'refund-route',
      refundAmountHalalas: 100_000, cancellationFeeHalalas: 0,
      reason: 'استرداد متزامن',
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/استرداد آخر/) });
  });
});
