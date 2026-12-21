import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { GET, POST } from '@/app/api/auth/invite/route';
import { agencies, users } from '@/lib/schema';
import { closeTestDb, getTestDb, SKIP_IF_NO_DB } from './test-db';

const mocks = vi.hoisted(() => ({
  verifyAuth: vi.fn(),
  getUserByEmail: vi.fn(),
  getUsers: vi.fn(),
  createUser: vi.fn(),
  setCustomUserClaims: vi.fn(),
  generatePasswordResetLink: vi.fn(),
  deleteUser: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api-auth')>(),
  verifyAuth: mocks.verifyAuth,
}));
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp: vi.fn() }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => mocks }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ success: true }),
  getClientIp: () => '127.0.0.1',
}));

const agencyId = 'invite-seats-' + crypto.randomUUID();
const ownerId = agencyId + '-owner';

function invite(email: string) {
  return POST(new Request('http://localhost/api/auth/invite', {
    method: 'POST',
    body: JSON.stringify({ email, nameAr: 'موظف اختبار', role: 'accountant' }),
  }));
}

describe.skipIf(SKIP_IF_NO_DB)('agency invitation seat limits', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    mocks.verifyAuth.mockResolvedValue({ agencyId, uid: ownerId, role: 'owner', permissions: null });
    mocks.getUserByEmail.mockRejectedValue({ code: 'auth/user-not-found' });
    mocks.createUser.mockImplementation(async ({ email }: { email: string }) => ({ uid: email }));
    mocks.generatePasswordResetLink.mockResolvedValue('https://example.invalid/setup');
    mocks.deleteUser.mockResolvedValue(undefined);

    const db = getTestDb();
    await db.insert(agencies).values({ id: agencyId, nameAr: 'وكالة اختبار الدعوات', maxUsers: 2 });
    await db.insert(users).values({ id: ownerId, agencyId, email: 'owner@example.invalid', role: 'owner' });
  });

  afterEach(async () => {
    await getTestDb().delete(agencies).where(eq(agencies.id, agencyId));
  });
  afterAll(closeTestDb);

  it('returns the Firebase accountant role when the database stores staff', async () => {
    const email = 'accountant@example.invalid';
    expect((await invite(email)).status).toBe(200);
    mocks.getUsers.mockResolvedValue({ users: [
      { uid: email, customClaims: { agencyId, role: 'accountant' }, metadata: {} },
      { uid: ownerId, customClaims: { agencyId, role: 'owner' }, metadata: { lastSignInTime: 'first sign-in' } },
    ] });
    const response = await GET(new Request('http://localhost/api/auth/invite'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ roles: { [email]: 'accountant', [ownerId]: 'owner' }, statuses: { [email]: 'pending' } });
  });

  it('creates one invitation for the last seat and cleans up the other Firebase account', async () => {
    let release!: () => void;
    const bothPrepared = new Promise<void>(resolve => { release = resolve; });
    let arrivals = 0;
    mocks.generatePasswordResetLink.mockImplementation(async () => {
      if (++arrivals === 2) release();
      await bothPrepared;
      return 'https://example.invalid/setup';
    });

    const results = await Promise.all([invite('first@example.invalid'), invite('second@example.invalid')]);
    expect(results.map(response => response.status).sort()).toEqual([200, 403]);
    const created = await results.find(response => response.ok)!.json();
    expect(await results.find(response => !response.ok)!.json())
      .toMatchObject({ code: 'INVITE_SEAT_LIMIT', maxUsers: 2 });

    const rows = await getTestDb().select().from(users).where(eq(users.agencyId, agencyId));
    expect(rows).toHaveLength(2);
    expect(rows.find(user => user.id === created.userId)).toMatchObject({ invitedBy: ownerId });
    expect(mocks.deleteUser).toHaveBeenCalledTimes(1);
    expect(mocks.deleteUser).not.toHaveBeenCalledWith(created.userId);
  });

  it('returns the configured limit without making an account when the agency is full', async () => {
    await getTestDb().update(agencies).set({ maxUsers: 1 }).where(eq(agencies.id, agencyId));
    const response = await invite('full@example.invalid');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'INVITE_SEAT_LIMIT', maxUsers: 1 });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it('keeps role rejection distinct from a seat-limit rejection', async () => {
    mocks.verifyAuth.mockResolvedValue({ agencyId, uid: ownerId, role: 'viewer', permissions: null });
    const response = await invite('denied@example.invalid');
    expect(response.status).toBe(403);
    expect(await response.json()).not.toHaveProperty('code');
    expect(mocks.createUser).not.toHaveBeenCalled();
  });
});
