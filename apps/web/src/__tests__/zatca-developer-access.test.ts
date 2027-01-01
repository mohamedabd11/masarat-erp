import { afterEach, expect, it, vi } from 'vitest';
import { ApiAuthError } from '@/lib/api-auth';
import { GET } from '@/app/api/agencies/zatca/developer-access/route';
import { zatcaDeveloperAccess } from '@/lib/zatca-developer-access';
const mock = vi.hoisted(() => ({agencyId: 'test-agency', role: 'owner', deny: false}));
vi.mock('@/lib/api-auth', async original => ({
  ...await original<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => {
    if (mock.deny) throw new ApiAuthError('Unauthorized', 401);
    return {agencyId: mock.agencyId, role: mock.role};
  },
}));
afterEach(() => { vi.unstubAllEnvs(); mock.deny = false; mock.role = 'owner'; });
function preview() { vi.stubEnv('VERCEL_ENV', 'preview'); vi.stubEnv('MASARAT_ZATCA_DEVELOPER_AGENCIES', 'test-agency, another-agency'); }
it('allows only the explicitly enabled agency and admin role in preview', () => {
  preview();
  expect(zatcaDeveloperAccess('test-agency', 'owner')).toMatchObject({available: true, reason: 'available'});
  expect(zatcaDeveloperAccess('test-agency', 'admin').available).toBe(true);
  expect(zatcaDeveloperAccess('different-agency', 'owner')).toMatchObject({available: false, reason: 'agency_not_allowed'});
});
it('explains denied role without granting access', () => {
  preview();
  for (const role of ['manager', 'accountant', 'agent', 'viewer']) expect(zatcaDeveloperAccess('test-agency', role)).toMatchObject({available: false, reason: 'admin_required'});
});
it('keeps the sandbox disabled outside preview even for an allowlisted owner', () => {
  preview(); vi.stubEnv('VERCEL_ENV', 'production');
  expect(zatcaDeveloperAccess('test-agency', 'owner')).toMatchObject({available: false, reason: 'preview_required'});
});
it('does not treat an empty allowlist as permission for an empty identity', () => {
  preview(); vi.stubEnv('MASARAT_ZATCA_DEVELOPER_AGENCIES', '');
  expect(zatcaDeveloperAccess('', 'owner').available).toBe(false);
  expect(zatcaDeveloperAccess('test-agency', 'owner').available).toBe(false);
});
it('returns a current, non-cacheable decision for the authenticated agency only', async () => {
  preview();
  const response = await GET(new Request('https://local/api/agencies/zatca/developer-access?agencyId=different-agency'));
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(response.headers.get('Vary')).toBe('Authorization');
  expect(await response.json()).toEqual({agencyId: 'test-agency', available: true, reason: 'available'});
});
it('reports an unlisted agency without returning the allowlist or credentials', async () => {
  preview(); vi.stubEnv('MASARAT_ZATCA_DEVELOPER_AGENCIES', 'private-other-agency');
  const response = await GET(new Request('https://local/api/agencies/zatca/developer-access'));
  expect(await response.json()).toEqual({agencyId: 'test-agency', available: false, reason: 'agency_not_allowed'});
});
it('does not expose eligibility to an unauthenticated request', async () => {
  preview(); mock.deny = true;
  const response = await GET(new Request('https://local/api/agencies/zatca/developer-access'));
  expect(response.status).toBe(401);
});
