import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { clearInvoice, generateZatcaKeyPair, reportInvoice, requestProductionCsid } from '@masarat/zatca';
import { POST as begin } from '@/app/api/agencies/zatca/onboard/route';
import { POST as complete } from '@/app/api/agencies/zatca/complete-onboarding/route';
import { POST as submit } from '@/app/api/agencies/zatca/developer-documents/route';
import { agencies, auditLog, zatcaProfiles } from '@/lib/schema';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';

const mock = vi.hoisted(() => ({ agencyId: '', key: null as ReturnType<typeof generateZatcaKeyPair> | null, token: '', finalToken: '' }));
vi.mock('@/lib/db', () => ({ get db() { return getTestDb(); } }));
vi.mock('@/lib/api-auth', async load => ({
  ...await load<typeof import('@/lib/api-auth')>(),
  verifyAuth: async () => ({ agencyId: mock.agencyId, uid: 'test-owner', role: 'owner' }),
}));
vi.mock('@/lib/crypto', () => ({
  encrypt: async (value: string) => 'fixture:' + value,
  decrypt: async (value: string) => value.slice('fixture:'.length),
}));
vi.mock('@masarat/zatca', async load => {
  const original = await load<typeof import('@masarat/zatca')>();
  return {
    ...original,
    generateZatcaKeyPair: (options: Parameters<typeof original.generateZatcaKeyPair>[0]) =>
      mock.key ??= original.generateZatcaKeyPair(options),
    requestComplianceCsid: vi.fn(async () => ({ requestID: 'test-request', binarySecurityToken: mock.token, secret: 'test-compliance' })),
    requestProductionCsid: vi.fn(async () => ({ requestID: 'test-final', binarySecurityToken: mock.finalToken, secret: 'test-final' })),
    checkCompliance: vi.fn(async () => ({ validationResults: { status: 'PASS' } })),
    reportInvoice: vi.fn(async () => ({ reportingStatus: 'REPORTED', validationResults: { status: 'PASS' } })),
    clearInvoice: vi.fn(async (payload: { invoice: string }) => {
      const xml = Buffer.from(payload.invoice, 'base64').toString();
      if (xml.includes('<cbc:IdentificationCode>SA</cbc:IdentificationCode><cbc:IdentificationCode>INVALID</cbc:IdentificationCode>')) {
        throw new original.ZatcaGatewayError(400, { validationResults: { status: 'ERROR',
          errorMessages: [{ type: 'ERROR', code: 'TEST-ADDRESS', message: 'Duplicate seller country code' }],
        } });
      }
      return { clearanceStatus: 'CLEARED', validationResults: { status: 'PASS' } };
    }),
  };
});

const send = (body: object) => new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) });

function prepareGatewayCertificates() {
  const key = generateZatcaKeyPair({ developer: true, vatNumber: '399999999900003', organizationName: 'Tests', crNumber: '' });
  const directory = mkdtempSync(join(tmpdir(), 'masarat-zatca-gateway-'));
  try {
    const file = join(directory, 'fixture.key');
    writeFileSync(file, key.privateKeyPem, { mode: 0o600 });
    mock.token = execFileSync('openssl', ['req', '-x509', '-new', '-key', file, '-subj', '/CN=Device', '-days', '1']).toString('base64');
    mock.finalToken = execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:secp256k1',
      '-nodes', '-keyout', join(directory, 'sandbox.key'), '-subj', '/CN=Sandbox sample', '-days', '1'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString('base64');
  } finally { rmSync(directory, { recursive: true }); }
}

describe.skipIf(SKIP_IF_NO_DB)('developer documents on PostgreSQL with a mocked gateway', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    await sql(`DELETE FROM audit_log WHERE agency_id = '${mock.agencyId}'`);
    await sql(`DELETE FROM agencies WHERE id = '${mock.agencyId}'`);
    mock.key = null;
    vi.clearAllMocks();
  });
  afterAll(closeTestDb);

  it('isolates onboarding, document sequence and rejections from the agency’s regular environment', async () => {
    mock.agencyId = 'dev-' + crypto.randomUUID();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('MASARAT_ZATCA_DEVELOPER_AGENCIES', mock.agencyId);
    const db = getTestDb();
    await db.insert(agencies).values({ id: mock.agencyId, nameAr: 'اختبار' });
    await db.insert(zatcaProfiles).values({ agencyId: mock.agencyId, environment: 'simulation', status: 'production',
      invoiceCounter: 4, lastInvoiceHash: 'simulation-only' });
    await db.insert(zatcaProfiles).values({ agencyId: mock.agencyId, environment: 'production', status: 'production',
      invoiceCounter: 10, lastInvoiceHash: 'production-only' });
    prepareGatewayCertificates();
    expect((await begin(send({ environment: 'developer' }))).status).toBe(200);
    const completed = await complete(send({ environment: 'developer' }));
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({ messages: expect.arrayContaining([expect.objectContaining({ code: 'DEVELOPER_SAMPLE_CSID' })]) });
    expect(requestProductionCsid).toHaveBeenCalledWith('test-request', mock.token, 'test-compliance', 'developer');
    for (const [kind, invalidAddress, status, upstreamStatus] of [
      ['b2b', false, 'submitted', 'CLEARED'], ['b2c', false, 'submitted', 'REPORTED'],
      ['credit_note', false, 'submitted', 'CLEARED'], ['b2b', true, 'rejected', undefined],
    ] as const) {
      const res = await submit(send({ kind, invalidAddress }));
      const data = await res.json();
      expect(res.status, JSON.stringify(data)).toBe(200);
      expect(data.document.result.status).toBe(status);
      if (upstreamStatus) expect(data.document.result.upstreamStatus).toBe(upstreamStatus);
      else expect(data.document.result.messages[0].code).toBe('TEST-ADDRESS');
    }
    const profiles = await db.select().from(zatcaProfiles).where(eq(zatcaProfiles.agencyId, mock.agencyId));
    expect(profiles.find(row => row.environment === 'simulation')).toMatchObject({ invoiceCounter: 4, lastInvoiceHash: 'simulation-only' });
    expect(profiles.find(row => row.environment === 'production')).toMatchObject({ invoiceCounter: 10, lastInvoiceHash: 'production-only' });
    const signingCert = new X509Certificate(Buffer.from(mock.token, 'base64'));
    const gatewayCert = new X509Certificate(Buffer.from(mock.finalToken, 'base64'));
    expect(profiles.find(row => row.environment === 'developer')).toMatchObject({ invoiceCounter: 4, status: 'production',
      credentials: { certificate: signingCert.toString(), finalToken: 'fixture:' + mock.finalToken } });
    for (const [payload, token, secret, environment] of [...vi.mocked(reportInvoice).mock.calls, ...vi.mocked(clearInvoice).mock.calls]) {
      expect([token, secret, environment]).toEqual([mock.finalToken, 'test-final', 'developer']);
      const xml = Buffer.from(payload.invoice, 'base64').toString();
      expect(xml).toContain(signingCert.raw.toString('base64'));
      expect(xml).not.toContain(gatewayCert.raw.toString('base64'));
    }
    const attempts = await db.select().from(auditLog).where(and(eq(auditLog.agencyId, mock.agencyId), eq(auditLog.resource, 'zatca_submission')));
    expect(attempts).toHaveLength(4);
    expect(JSON.stringify(attempts)).not.toContain('test-final');
    expect(JSON.stringify(attempts)).toContain('TEST-ADDRESS');
  });

  it('rejects a final certificate issued for a different key in simulation', async () => {
    mock.agencyId = 'sim-' + crypto.randomUUID();
    vi.stubEnv('VERCEL_ENV', 'preview');
    const db = getTestDb();
    await db.insert(agencies).values({ id: mock.agencyId, nameAr: 'اختبار' });
    prepareGatewayCertificates();
    expect((await begin(send({ environment: 'simulation', vatNumber: '399999999900003', otp: '000000' }))).status).toBe(200);
    const response = await complete(send({ environment: 'simulation' }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: 'الشهادة المستلمة لا تطابق طلب التأهيل' });
    const [profile] = await db.select().from(zatcaProfiles).where(eq(zatcaProfiles.agencyId, mock.agencyId));
    expect(profile?.status).toBe('compliance');
    expect(profile?.credentials?.finalToken).toBeUndefined();
  });
});
