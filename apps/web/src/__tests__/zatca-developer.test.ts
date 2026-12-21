import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearInvoice, generateZatcaKeyPair, reportInvoice, requestComplianceCsid, requestProductionCsid, ZatcaGatewayError } from '@masarat/zatca';

vi.mock('@/lib/db', () => ({ db: {} }));

import { developerSample, prepareZatcaSample } from '@/lib/zatca-developer-samples';
import { ZATCA_GENESIS_PIH } from '@/lib/zatca-einvoice';
import { assertZatcaEnvironmentAccess, DEVELOPER_OTP, DEVELOPER_VAT_NUMBER, developerZatcaEnabled, readZatcaCertificate, zatcaMessages } from '@/lib/zatca-profile';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const payload = { uuid: 'dev-invoice', invoiceHash: 'example-hash', invoice: 'example-body' };

describe('ZATCA developer sandbox', () => {
  it('requires a preview deployment and the test agency allowlist', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('MASARAT_ZATCA_DEVELOPER_AGENCIES', 'test-agency');
    expect(developerZatcaEnabled('test-agency')).toBe(false);
    expect(() => assertZatcaEnvironmentAccess('test-agency', 'developer')).toThrow();
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(developerZatcaEnabled('test-agency')).toBe(true);
    expect(() => assertZatcaEnvironmentAccess('other-agency', 'developer')).toThrow();
    expect(() => assertZatcaEnvironmentAccess('test-agency', 'production')).toThrow();
  });

  it('uses only the official developer sandbox endpoints for developer calls', async () => {
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    await requestComplianceCsid('test CSR', DEVELOPER_OTP, 'developer');
    await requestProductionCsid('test-request', 'test-token', 'test-secret', 'developer');
    await clearInvoice(payload, 'test-token', 'test-secret', 'developer');
    await reportInvoice(payload, 'test-token', 'test-secret', 'developer');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/compliance', '/production/csids', '/invoices/clearance/single', '/invoices/reporting/single',
    ].map(suffix => 'https://gw-fatoora.zatca.gov.sa/e-invoicing/developer-portal' + suffix));
    expect(new Headers(fetchMock.mock.calls[0]?.[1].headers).get('OTP')).toBe(DEVELOPER_OTP);
    expect(new Headers(fetchMock.mock.calls[2]?.[1].headers).get('Clearance-Status')).toBe('1');
    expect(new Headers(fetchMock.mock.calls[3]?.[1].headers).get('Clearance-Status')).toBe('0');
  });

  it('preserves validation diagnostics and removes secrets from visible errors', async () => {
    const fetchMock = vi.fn(async () => Response.json({ validationResults: { status: 'ERROR',
      errorMessages: [{ code: 'BR-SAMPLE', message: 'Rejected test-secret', type: 'ERROR' }],
    } }, { status: 400 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(clearInvoice(payload, 'test-token', 'test-secret', 'developer')).rejects.toBeInstanceOf(ZatcaGatewayError);
    try {
      await clearInvoice(payload, 'test-token', 'test-secret', 'developer');
    } catch (error) {
      expect(zatcaMessages((error as ZatcaGatewayError).response, ['test-secret'])).toEqual([
        { level: 'error', code: 'BR-SAMPLE', message: 'Rejected [redacted]' },
      ]);
    }
  });

  it('recognizes a gateway page returned in place of a JSON response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Unavailable</html>', { status: 200 })));
    await expect(requestComplianceCsid('test CSR', DEVELOPER_OTP, 'developer'))
      .rejects.toMatchObject({ status: 200, malformedResponse: true });
  });

  it('produces a verifiable SDK-style developer CSR and reads the EC certificate for its key', () => {
    const { csrPem, privateKeyPem } = generateZatcaKeyPair({
      developer: true, vatNumber: DEVELOPER_VAT_NUMBER, organizationName: 'Masarat Sandbox', crNumber: '',
    });
    const request = execFileSync('openssl', ['req', '-text', '-verify', '-noout'], { input: csrPem, encoding: 'utf8' });
    expect(request).toContain('secp256k1');
    expect(request).toContain(DEVELOPER_VAT_NUMBER);
    expect(request).toContain('TSTZATCA-Code-Signing');
    const directory = mkdtempSync(join(tmpdir(), 'masarat-zatca-csr-'));
    let cert: string;
    try {
      const path = join(directory, 'fixture.key');
      writeFileSync(path, privateKeyPem, { mode: 0o600 });
      cert = execFileSync('openssl', ['req', '-x509', '-new', '-key', path, '-subj', '/CN=Test', '-days', '1'], { encoding: 'utf8' });
    } finally { rmSync(directory, { recursive: true }); }
    const der = new X509Certificate(cert).raw.toString('base64');
    expect(readZatcaCertificate(der, privateKeyPem).pem).toContain('BEGIN CERTIFICATE');
    expect(readZatcaCertificate(Buffer.from(cert).toString('base64'), privateKeyPem).pem).toContain('BEGIN CERTIFICATE');
    expect(readZatcaCertificate(Buffer.from(der).toString('base64'), privateKeyPem).pem).toContain('BEGIN CERTIFICATE');
    expect(readZatcaCertificate(cert, privateKeyPem).pem).toContain('BEGIN CERTIFICATE');

    const original = { id: '00000000-0000-4000-8000-000000000001', number: 'DEV-000001' };
    const record = developerSample({
      id: '00000000-0000-4000-8000-000000000002', number: 'DEV-000002', date: new Date('2026-12-20T09:00:00Z'),
      vatNumber: DEVELOPER_VAT_NUMBER, business: true, type: '381', original,
    });
    const signed = prepareZatcaSample(record, ZATCA_GENESIS_PIH, 2, privateKeyPem, cert);
    const xml = Buffer.from(signed.invoice, 'base64').toString();
    expect(xml).toContain('DEV-000001');
    expect(xml).toContain(DEVELOPER_VAT_NUMBER);
    expect(xml).toContain('Riyadh Test Street');
    expect(xml).toContain('<cbc:ActualDeliveryDate>2026-12-20</cbc:ActualDeliveryDate>');
    expect(xml).toContain('<cbc:InstructionNote>Sandbox test service adjustment</cbc:InstructionNote>');
  });
});
