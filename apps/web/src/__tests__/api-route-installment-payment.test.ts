import { beforeEach, describe, expect, it, vi } from 'vitest';

// These fixtures model an agency without configured treasury accounts.
// Real account selection and posting run in treasury-cycle.integration.test.ts.
vi.mock('@/lib/treasury', () => ({
  treasuryAccount: vi.fn().mockResolvedValue(null),
  moveFunds: vi.fn().mockResolvedValue(undefined),
  reverseFunds: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('next/server', () => ({
  NextResponse: { json: (data: unknown, init?: { status?: number }) => ({ status: init?.status ?? 200, json: async () => data }) },
}));

const mocks = vi.hoisted(() => {
  class ApiAuthError extends Error { constructor(message: string, public status: number) { super(message); } }
  class BusinessError extends Error { constructor(message: string, public status: number) { super(message); } }
  const selected: unknown[][] = [];
  const updated: string[] = [];
  const chain = (rows: unknown[]) => {
    const promise = Promise.resolve(rows);
    const value: Record<string, unknown> = {};
    for (const method of ['from', 'where', 'for', 'limit', 'returning']) value[method] = vi.fn().mockReturnValue(value);
    value.then = promise.then.bind(promise);
    value.catch = promise.catch.bind(promise);
    return value;
  };
  const tx = {
    select: vi.fn(() => chain(selected.shift() ?? [])),
    insert: vi.fn(() => { const value = chain([]); value.values = vi.fn().mockReturnValue(value); return value; }),
    update: vi.fn((table: { _name: string }) => {
      updated.push(table._name);
      const rows = table._name === 'invoices'
        ? [{ paidHalalas: 5_000, creditedHalalas: 0, totalHalalas: 10_000 }]
        : [{ id: 'updated' }];
      const value = chain(rows);
      value.set = vi.fn().mockReturnValue(value);
      return value;
    }),
  };
  const db = { transaction: vi.fn((fn: (value: typeof tx) => Promise<unknown>) => fn(tx)) };
  return { ApiAuthError, BusinessError, selected, updated, db, verifyAuth: vi.fn(), assertRole: vi.fn() };
});

vi.mock('@/lib/api-auth', () => ({
  verifyAuth: mocks.verifyAuth, assertRole: mocks.assertRole,
  ApiAuthError: mocks.ApiAuthError, BusinessError: mocks.BusinessError,
  ROLES_ACCOUNTANT_UP: ['owner', 'admin', 'manager', 'accountant'],
}));
vi.mock('@/lib/db', () => ({ db: mocks.db }));
vi.mock('@/lib/post-once', () => ({
  postOnce: async (_agency: string, _operation: string, _body: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    ({ replayed: false, result: await mocks.db.transaction(fn) }),
}));

vi.mock('@/lib/invoice-counter', () => ({
  getNextReceiptNumber: vi.fn().mockResolvedValue('RCT-1'), getNextJournalNumber: vi.fn().mockResolvedValue('JE-1'),
}));
vi.mock('@/lib/period-lock', () => ({ assertPeriodOpen: vi.fn().mockResolvedValue(undefined) }));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => ({})), and: vi.fn((...values: unknown[]) => ({ values })),
  inArray: vi.fn(() => ({})), sql: vi.fn((strings: TemplateStringsArray) => strings.join('')),
}));
vi.mock('@/lib/schema', () => ({
  auditLog: { _name: 'auditLog', table: 'auditLog' },
  bookings: { _name: 'bookings', id: 'id', agencyId: 'agencyId', status: 'status', paidHalalas: 'paidHalalas' },
  invoices: { _name: 'invoices', id: 'id', agencyId: 'agencyId', bookingId: 'bookingId', status: 'status', paidHalalas: 'paidHalalas', creditedHalalas: 'creditedHalalas', totalHalalas: 'totalHalalas' },
  payments: { _name: 'payments' }, paymentPlans: { _name: 'paymentPlans', id: 'id', agencyId: 'agencyId', bookingId: 'bookingId', status: 'status' },
  paymentPlanInstallments: { _name: 'paymentPlanInstallments', id: 'id', agencyId: 'agencyId', bookingId: 'bookingId', planId: 'planId', status: 'status' },
  journalEntries: { _name: 'journalEntries' }, journalLines: { _name: 'journalLines' },
}));

import { POST } from '@/app/api/bookings/[id]/payment-plan/installments/[installmentId]/pay/route';

const INSTALLMENT = { id: 'inst-1', agencyId: 'agency-1', bookingId: 'booking-1', invoiceId: 'inv-1', planId: 'plan-1', installmentNumber: 1, amountHalalas: 5_000, status: 'pending' };
const SECOND_INSTALLMENT = { ...INSTALLMENT, id: 'inst-2', installmentNumber: 2 };
const INVOICE = { type: '388', id: 'inv-1', agencyId: 'agency-1', bookingId: 'booking-1', invoiceNumber: 'INV-1', customerId: 'cust-1', buyerNameAr: 'عميل', totalHalalas: 10_000, paidHalalas: 0, creditedHalalas: 0, status: 'issued' };
const context = { params: { id: 'booking-1', installmentId: 'inst-1' } };
function request() {
  return new Request('http://localhost/api/bookings/booking-1/payment-plan/installments/inst-1/pay', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paymentMethod: 'cash' }),
  });
}

describe('دفع أقساط العملاء', () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.selected.length = 0; mocks.updated.length = 0;
    mocks.verifyAuth.mockResolvedValue({ uid: 'user-1', agencyId: 'agency-1', role: 'accountant' });
  });

  it('يرفض دفع قسط تابع لخطة ملغاة', async () => {
    mocks.selected.push([INSTALLMENT], [INVOICE], [{ status: 'cancelled' }]);
    const res = await POST(request(), context);
    expect(res.status).toBe(422);
  });

  it('يرفض دفع قسط على فاتورة غير قابلة للتحصيل', async () => {
    mocks.selected.push([INSTALLMENT], [{ ...INVOICE, status: 'draft' }]);
    const res = await POST(request(), context);
    expect(res.status).toBe(422);
  });

  it('يرفض تحصيل قسط سُوّي بالكامل بالإشعار الدائن دون كتابة دفعة', async () => {
    mocks.selected.push(
      [INSTALLMENT],
      [{ ...INVOICE, creditedHalalas: 6_000, status: 'partial' }],
      [{ status: 'active', total: 10_000 }],
      [INSTALLMENT, SECOND_INSTALLMENT],
    );
    const res = await POST(request(), context);
    expect(res.status).toBe(422);
    expect(mocks.updated).toHaveLength(0);
  });

  it('يحدّث الفاتورة والحجز والقسط عند الدفع الصحيح', async () => {
    mocks.selected.push([INSTALLMENT], [INVOICE], [{ status: 'active', total: 10_000 }], [INSTALLMENT, SECOND_INSTALLMENT], [SECOND_INSTALLMENT]);
    const res = await POST(request(), context);
    expect(res.status).toBe(200);
    expect(mocks.updated).toEqual(expect.arrayContaining(['invoices', 'bookings', 'paymentPlanInstallments']));
  });
});
