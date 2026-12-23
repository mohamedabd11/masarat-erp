import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockVerifyIdToken,
  mockSelect,
  mockSetTenantContext,
  selectOutcomes,
} = vi.hoisted(() => ({
  mockVerifyIdToken: vi.fn(),
  mockSelect: vi.fn(),
  mockSetTenantContext: vi.fn(),
  selectOutcomes: [] as Array<unknown[] | Error>,
}));

vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: mockVerifyIdToken }),
}));
vi.mock('@/lib/tenant-context', () => ({ setTenantContext: mockSetTenantContext }));
vi.mock('drizzle-orm', () => ({
  eq: vi.fn((...args: unknown[]) => ({ op: 'eq', args })),
  and: vi.fn((...args: unknown[]) => ({ op: 'and', args })),
}));
vi.mock('@/lib/schema', () => ({
  agencies: { id: 'agencies.id', isActive: 'agencies.isActive', subscriptionStatus: 'agencies.subscriptionStatus', enabledModules: 'agencies.enabledModules' },
  agencyFeatures: { agencyId: 'features.agencyId', featureKey: 'features.featureKey', overrideType: 'features.overrideType' },
  users: { id: 'users.id', agencyId: 'users.agencyId', permissions: 'users.permissions', isActive: 'users.isActive' },
}));
vi.mock('@/lib/db-context', () => ({
  readForAgency: async (_id: string, read: (tx: unknown) => Promise<unknown>) => read({ select: mockSelect }),
}));

import { verifyAuth } from '@/lib/api-auth';

function makeSelectChain(outcome: unknown[] | Error) {
  const chain = {
    from: vi.fn(),
    where: vi.fn(),
    limit: vi.fn(),
    then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) => outcome instanceof Error ? Promise.reject(outcome).then(resolve,reject) : Promise.resolve(outcome).then(resolve,reject),
  };
  chain.from.mockReturnValue(chain);
  chain.where.mockReturnValue(chain);
  chain.limit.mockImplementation(async () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  });
  return chain;
}

function request(path = '/api/bookings') {
  return new Request(`http://localhost${path}`, {
    headers: { Authorization: 'Bearer valid-token' },
  });
}

describe('verifyAuth — fail-closed account and permission checks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectOutcomes.splice(0);
    mockVerifyIdToken.mockResolvedValue({
      uid: 'user-1',
      agencyId: 'agency-1',
      role: 'agent',
      email: 'agent@example.test',
    });
    mockSelect.mockImplementation(() => makeSelectChain(selectOutcomes.shift() ?? []));
  });


  it.each(['owner','admin','accountant'])('enforces a platform-revoked feature for %s even with valid user grants',async role=>{
    mockVerifyIdToken.mockResolvedValue({uid:'user-1',agencyId:'agency-1',role});
    selectOutcomes.push([{isActive:true,subscriptionStatus:'active'}],[{agencyId:'agency-1',permissions:null,isActive:true}],[{featureKey:'quotes',overrideType:'revoke'}]);
    await expect(verifyAuth(request('/api/quotes'))).rejects.toMatchObject({status:403});
  });
  it('keeps an unrelated section usable and fails closed when feature lookup fails',async()=>{
    selectOutcomes.push([{isActive:true,subscriptionStatus:'active'}],[{agencyId:'agency-1',permissions:null,isActive:true}],[{featureKey:'quotes',overrideType:'revoke'}]);
    await expect(verifyAuth(request('/api/bookings'))).resolves.toMatchObject({revokedFeatures:['quotes']});
    selectOutcomes.push([{isActive:true,subscriptionStatus:'active'}],[{agencyId:'agency-1',permissions:null,isActive:true}],new Error('feature store unavailable'));
    await expect(verifyAuth(request('/api/bookings'))).rejects.toMatchObject({status:503});
  });

  it('allows an active user with an explicit feature grant', async () => {
    selectOutcomes.push(
      [{ isActive: true, subscriptionStatus: 'trial' }],
      [{ agencyId: 'agency-1', permissions: '["bookings"]', isActive: true }],
    );

    await expect(verifyAuth(request())).resolves.toMatchObject({
      uid: 'user-1',
      agencyId: 'agency-1',
      permissions: ['bookings'],
    });
    expect(mockSetTenantContext).toHaveBeenCalledWith('agency-1');
  });

  it('blocks a valid Firebase token when the database user row is missing', async () => {
    selectOutcomes.push(
      [{ isActive: true, subscriptionStatus: 'trial' }],
      [],
    );

    await expect(verifyAuth(request())).rejects.toMatchObject({ status: 403 });
  });

  it.each(['/api/invoices', '/api/invoices/create', '/api/payments', '/api/receipts', '/api/banking', '/api/accounting/journal', '/api/employees'])('rejects stale booking-agent grants at %s', async path => {
    selectOutcomes.push(
      [{ isActive: true, subscriptionStatus: 'active' }],
      [{ agencyId: 'agency-1', permissions: '["invoices","payments","receipt_vouchers","banking","accounting","employees"]', isActive: true }],
    );
    await expect(verifyAuth(request(path))).rejects.toMatchObject({ status: 403 });
  });

  it('denies finance API access to an owner when the agency disables accounting', async () => {
    mockVerifyIdToken.mockResolvedValue({ uid: 'user-1', agencyId: 'agency-1', role: 'owner' });
    selectOutcomes.push(
      [{ isActive: true, subscriptionStatus: 'active', enabledModules: '{"enabled":["bookings","customers"]}' }],
      [{ agencyId: 'agency-1', permissions: null, isActive: true }],
    );
    await expect(verifyAuth(request('/api/payments'))).rejects.toMatchObject({ status: 403 });
  });

  it('blocks access when the account-status lookup fails', async () => {
    selectOutcomes.push(
      new Error('database unavailable'),
      [{ agencyId: 'agency-1', permissions: '["bookings"]', isActive: true }],
    );

    await expect(verifyAuth(request())).rejects.toMatchObject({ status: 503 });
  });

  it('does not turn malformed stored permissions into full access', async () => {
    selectOutcomes.push(
      [{ isActive: true, subscriptionStatus: 'trial' }],
      [{ agencyId: 'agency-1', permissions: 'not-json', isActive: true }],
    );

    await expect(verifyAuth(request('/api/accounting/journal')))
      .rejects.toMatchObject({ status: 403 });
  });
});
