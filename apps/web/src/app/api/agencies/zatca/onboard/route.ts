import { NextResponse } from 'next/server';
import { assertRole, BusinessError, handleApiError, ROLES_ADMIN_ONLY, verifyAuth } from '@/lib/api-auth';
import { encrypt } from '@/lib/crypto';
import { generateZatcaKeyPair, requestComplianceCsid, ZatcaGatewayError } from '@masarat/zatca';
import {
  assertZatcaEnvironmentAccess, claimZatcaProfile, DEVELOPER_OTP, DEVELOPER_VAT_NUMBER, describeZatcaFailure,
  finishZatcaProfile, parseZatcaEnvironment, readZatcaCertificate, zatcaFailureDiagnostic, zatcaMessages,
} from '@/lib/zatca-profile';

export async function POST(request: Request) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BusinessError('الطلب غير صالح', 400);
    const environment = parseZatcaEnvironment(body.environment ?? 'simulation');
    assertZatcaEnvironmentAccess(agencyId, environment);
    const developer = environment === 'developer';
    const otp = developer ? DEVELOPER_OTP : typeof body.otp === 'string' ? body.otp.trim() : '';
    if (!/^\d{6}$/.test(otp)) throw new BusinessError('أدخل رمز OTP المكوّن من 6 أرقام', 422);
    const { agency, operation } = await claimZatcaProfile(agencyId, environment, false);
    const scope = { agencyId, uid, environment, operation, stage: 'compliance' as const };
    let step: 'csr' | 'gateway' | 'certificate' | 'save' = 'csr';
    try {
      const vatNumber = developer ? DEVELOPER_VAT_NUMBER : (typeof body.vatNumber === 'string' ? body.vatNumber.trim() : agency.vatNumber);
      if (!vatNumber || !/^3\d{13}3$/.test(vatNumber)) throw new BusinessError('أدخل رقمًا ضريبيًا صالحًا من 15 خانة', 422);
      const organizationName = developer ? 'Masarat Sandbox' : agency.nameAr;
      const crNumber = developer ? '1010000000' : typeof body.crNumber === 'string' ? body.crNumber.trim() : agency.crNumber ?? '';
      const key = generateZatcaKeyPair({ vatNumber, organizationName, crNumber, developer });
      step = 'gateway';
      const result = await requestComplianceCsid(key.csrPem, otp, environment);
      if (!result.binarySecurityToken || !result.secret || !result.requestID) {
        throw new BusinessError('لم تُصدر بوابة ZATCA بيانات شهادة الامتثال', 422);
      }
      step = 'certificate';
      const { pem, expiry } = readZatcaCertificate(result.binarySecurityToken, key.privateKeyPem);
      step = 'save';
      await finishZatcaProfile({ ...scope, activate: !developer, fields: {
        status: 'compliance', vatNumber, certificateExpiry: expiry,
        credentials: { certificate: pem, requestId: String(result.requestID), privateKey: await encrypt(key.privateKeyPem),
          complianceToken: await encrypt(result.binarySecurityToken), complianceSecret: await encrypt(result.secret) },
      } });
      return NextResponse.json({ success: true, status: 'compliance' });
    } catch (err) {
      console.warn(JSON.stringify({ event: 'zatca_compliance_failed', environment, step, ...zatcaFailureDiagnostic(err) }));
      const error = step === 'certificate' && !(err instanceof BusinessError)
        ? 'أُعيدت بيانات شهادة من البوابة، وتعذّرت قراءتها كشهادة X.509.'
        : describeZatcaFailure(err);
      const messages = err instanceof ZatcaGatewayError ? zatcaMessages(err.response) : [];
      await finishZatcaProfile({ ...scope, fields: { status: 'error', errorMessage: error }, messages });
      return NextResponse.json({ error, messages, step }, { status: err instanceof BusinessError ? err.status : 502 });
    }
  } catch (err) {
    return handleApiError(err, 'zatca_onboard_failed');
  }
}
