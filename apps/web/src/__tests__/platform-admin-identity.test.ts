import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requirePlatformAdmin } from '@/lib/platform-admin-auth';
import { hasServiceContext } from '@/lib/tenant-context';
import { isSuperAdmin } from '@/lib/auth';

const firebase = vi.hoisted(() => ({ verifyIdToken: vi.fn(), getUser: vi.fn() }));
vi.mock('@/lib/firebase-admin', () => ({ ensureAdminApp() {} }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => firebase }));
const request = () => new Request('https://test.invalid/api/admin/agencies', { headers: { Authorization: 'Bearer synthetic' } });

describe('platform administrator identity binding', () => {
  beforeEach(() => {
    vi.stubEnv('SUPER_ADMIN_EMAIL', 'owner@example.invalid');
    vi.stubEnv('SUPER_ADMIN_UID', 'verified-owner');
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID', 'masarat-erp-production');
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', '');
    firebase.verifyIdToken.mockReset().mockResolvedValue({ uid: 'verified-owner', email: 'owner@example.invalid', email_verified: true });
    firebase.getUser.mockReset().mockResolvedValue({ uid: 'verified-owner', email: 'owner@example.invalid', emailVerified: true, disabled: false });
  });
  afterEach(() => { vi.unstubAllEnvs(); });
  it('grants explicit service scope only to the bound verified live identity with revocation checking', async () => {
    await expect(requirePlatformAdmin(request())).resolves.toMatchObject({ uid: 'verified-owner' });
    expect(firebase.verifyIdToken).toHaveBeenCalledWith('synthetic', true);
    expect(hasServiceContext()).toBe(true);
  });
  it.each(['deployment', 'public-project', 'server-project'])('fails closed without a UID for production detected through %s', async source => {
    vi.stubEnv('SUPER_ADMIN_UID', ''); vi.stubEnv('VERCEL_ENV', source === 'deployment' ? 'production' : 'preview');
    vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID', source === 'public-project' ? 'masarat-erp-production' : 'masarat-staging');
    vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', source === 'server-project' ? JSON.stringify({ project_id: 'masarat-erp-production' }) : '');
    await expect(requirePlatformAdmin(request())).rejects.toThrow('SUPER_ADMIN_UID');
    expect(hasServiceContext()).toBe(false); expect(firebase.verifyIdToken).not.toHaveBeenCalled();
  });
  it.each([
    { uid: 'recreated-account', email: 'owner@example.invalid', email_verified: true },
    { uid: 'verified-owner', email: 'other@example.invalid', email_verified: true },
    { uid: 'verified-owner', email: 'owner@example.invalid', email_verified: false },
  ])('rejects a token with mismatched or unverified identity %#', async claims => {
    firebase.verifyIdToken.mockResolvedValue(claims);
    await expect(requirePlatformAdmin(request())).rejects.toThrow('FORBIDDEN'); expect(hasServiceContext()).toBe(false);
  });
  it.each([
    { uid: 'different-user', email: 'owner@example.invalid', emailVerified: true, disabled: false },
    { uid: 'verified-owner', email: 'other@example.invalid', emailVerified: true, disabled: false },
    { uid: 'verified-owner', email: 'owner@example.invalid', emailVerified: false, disabled: false },
    { uid: 'verified-owner', email: 'owner@example.invalid', emailVerified: true, disabled: true },
  ])('rejects changed live identity or verification %#', async user => {
    firebase.getUser.mockResolvedValue(user);
    await expect(requirePlatformAdmin(request())).rejects.toThrow('FORBIDDEN'); expect(hasServiceContext()).toBe(false);
  });
  it.each(['auth/id-token-revoked', 'auth/user-disabled', 'auth/argument-error'])('denies SDK-rejected tokens without retaining service authorization: %s', async code => {
    await requirePlatformAdmin(request()); expect(hasServiceContext()).toBe(true);
    firebase.verifyIdToken.mockRejectedValue({ code });
    await expect(requirePlatformAdmin(request())).rejects.toThrow('FORBIDDEN'); expect(hasServiceContext()).toBe(false);
  });
  it('denies a deleted account and does not cache an earlier grant', async () => {
    await requirePlatformAdmin(request());
    firebase.getUser.mockRejectedValue({ code: 'auth/user-not-found' });
    await expect(requirePlatformAdmin(request())).rejects.toThrow('FORBIDDEN'); expect(hasServiceContext()).toBe(false);
  });
  it('preserves current nonproduction access but enforces binding when a UID is configured there', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview'); vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID', 'masarat-staging'); vi.stubEnv('SUPER_ADMIN_UID', '');
    firebase.verifyIdToken.mockResolvedValue({ uid: 'legacy-preview', email: 'owner@example.invalid' });
    firebase.getUser.mockResolvedValue({ uid: 'legacy-preview', email: 'owner@example.invalid', disabled: false });
    await requirePlatformAdmin(request()); expect(hasServiceContext()).toBe(true);
    vi.stubEnv('SUPER_ADMIN_UID', 'verified-owner');
    await expect(requirePlatformAdmin(request())).rejects.toThrow('FORBIDDEN'); expect(hasServiceContext()).toBe(false);
  });
  it('never uses the legacy email-only helper to authorize a production or bound account', () => {
    expect(isSuperAdmin('owner@example.invalid')).toBe(false);
    vi.stubEnv('VERCEL_ENV','preview');vi.stubEnv('NEXT_PUBLIC_FIREBASE_PROJECT_ID','masarat-staging');
    expect(isSuperAdmin('owner@example.invalid')).toBe(false);
    vi.stubEnv('SUPER_ADMIN_UID','');expect(isSuperAdmin('OWNER@example.invalid')).toBe(true);
  });
});
