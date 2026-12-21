import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { checkCompliance, requestProductionCsid, ZatcaGatewayError } from '@masarat/zatca';
import { assertRole, BusinessError, handleApiError, ROLES_ADMIN_ONLY, verifyAuth } from '@/lib/api-auth';
import { decrypt, encrypt } from '@/lib/crypto';
import { readForAgency } from '@/lib/db-context';
import { agencies } from '@/lib/schema';
import { buildZatcaInvoiceRecord, ZATCA_GENESIS_PIH } from '@/lib/zatca-einvoice';
import { developerSample, prepareZatcaSample } from '@/lib/zatca-developer-samples';
import {
  assertZatcaEnvironmentAccess, claimZatcaProfile, describeZatcaFailure, finishZatcaProfile, inspectZatcaCertificate,
  parseZatcaEnvironment, readZatcaCertificate, zatcaFailureDiagnostic, zatcaMessages,
} from '@/lib/zatca-profile';

export const maxDuration = 100;

export async function POST(request: Request) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    const body = await request.json().catch(() => ({}));
    const [selected] = await readForAgency(agencyId, tx => tx.select({ environment: agencies.zatcaEnvironment })
      .from(agencies).where(eq(agencies.id, agencyId)));
    const environment = parseZatcaEnvironment(body?.environment ?? selected?.environment ?? 'simulation');
    assertZatcaEnvironmentAccess(agencyId, environment);
    const { agency, profile, operation } = await claimZatcaProfile(agencyId, environment, true);
    const scope = { agencyId, uid, environment, operation, stage: 'final' as const };
    const messages: ReturnType<typeof zatcaMessages> = [];
    let step: 'compliance_documents' | 'gateway' | 'certificate' | 'save' = 'compliance_documents';
    let sensitive: string[] = [];
    try {
      const stored = profile.credentials!;
      const [token, secret, key] = await Promise.all([
        decrypt(stored.complianceToken), decrypt(stored.complianceSecret), decrypt(stored.privateKey),
      ]);
      sensitive = [token, secret, key, stored.certificate];
      const developerSigningCertificate = environment === 'developer' ? readZatcaCertificate(stored.certificate, key) : undefined;
      const vatNumber = profile.vatNumber!;
      const date = new Date();
      const prefix = operation.slice(0, 8);
      const samples = environment === 'developer' ? [false, true].flatMap(business => {
        const original = { id: crypto.randomUUID(), number: 'DEV-CHECK-' + prefix + (business ? '-STD' : '-SIM') };
        return [
          developerSample({ ...original, date, vatNumber, business }),
          developerSample({ id: crypto.randomUUID(), number: original.number + '-CN', date, vatNumber, business, original, type: '381' }),
          developerSample({ id: crypto.randomUUID(), number: original.number + '-DN', date, vatNumber, business, original, type: '383' }),
        ];
      }) : [buildZatcaInvoiceRecord({
        uuid: crypto.randomUUID(), invoiceNumber: 'COMP-' + prefix, issueDateTime: date,
        sellerNameAr: agency.nameAr, sellerNameEn: agency.nameEn, vatNumber, crNumber: agency.crNumber,
        buyerName: 'عميل اختبار الامتثال', buyerVatNumber: null, vatRatePercent: 15,
        subtotalHalalas: 10000, vatHalalas: 1500, totalHalalas: 11500,
      })];
      let pih = ZATCA_GENESIS_PIH;
      for (const [index, sample] of samples.entries()) {
        const payload = prepareZatcaSample(sample, pih, index + 1, key, stored.certificate);
        const result = await checkCompliance(payload, token, secret, environment);
        messages.push(...zatcaMessages(result, sensitive));
        if (!['PASS', 'WARNING'].includes(result.validationResults?.status)) {
          throw new BusinessError('لم يجتز مستند اختبار الامتثال التحقق لدى ZATCA', 422);
        }
        pih = payload.invoiceHash;
      }
      step = 'gateway';
      const final = await requestProductionCsid(stored.requestId, token, secret, environment);
      if (!final.binarySecurityToken || !final.secret) throw new BusinessError('لم تُصدر بوابة ZATCA الشهادة النهائية', 422);
      sensitive.push(final.binarySecurityToken, final.secret);
      step = 'certificate';
      // The developer portal issues test API credentials. Its sample CSID can
      // carry another public key, so sign test documents with the verified CSID
      // issued for this developer device during compliance.
      if (developerSigningCertificate && !inspectZatcaCertificate(final.binarySecurityToken, key).matchesKey) {
        messages.push({ level: 'info', code: 'DEVELOPER_SAMPLE_CSID',
          message: 'أعادت البوابة بيانات اتصال تجريبية. تُوقّع مستندات المطورين بشهادة الامتثال المطابقة لمفتاح الجهاز.' });
      }
      const { pem, expiry } = developerSigningCertificate ?? readZatcaCertificate(final.binarySecurityToken, key);
      step = 'save';
      await finishZatcaProfile({ ...scope, activate: environment !== 'developer', messages, fields: {
        status: 'production', onboardedAt: new Date(), certificateExpiry: expiry,
        credentials: { ...stored, certificate: pem, finalToken: await encrypt(final.binarySecurityToken), finalSecret: await encrypt(final.secret) },
      } });
      return NextResponse.json({ success: true, status: 'production', messages });
    } catch (err) {
      console.warn(JSON.stringify({ event: 'zatca_final_failed', environment, step, ...zatcaFailureDiagnostic(err) }));
      if (err instanceof ZatcaGatewayError) messages.push(...zatcaMessages(err.response, sensitive));
      const error = describeZatcaFailure(err);
      await finishZatcaProfile({ ...scope, fields: { status: 'compliance', errorMessage: error }, messages });
      return NextResponse.json({ error, messages }, { status: err instanceof BusinessError ? err.status : 502 });
    }
  } catch (err) {
    return handleApiError(err, 'zatca_complete_failed');
  }
}
