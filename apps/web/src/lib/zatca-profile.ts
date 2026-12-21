import { createPrivateKey, X509Certificate } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { decodeCsid, ZatcaGatewayError, type ZatcaEnvironment, type ZatcaInvoiceSubmitResponse } from '@masarat/zatca';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { agencies, auditLog, zatcaProfiles, type ZatcaDeveloperResult } from '@/lib/schema';

export const DEVELOPER_VAT_NUMBER = '399999999900003';
export const DEVELOPER_OTP = '123456';

export function developerZatcaEnabled(agencyId: string) {
  return process.env.VERCEL_ENV === 'preview' &&
    (process.env.MASARAT_ZATCA_DEVELOPER_AGENCIES ?? '').split(',').some(id => id.trim() === agencyId);
}

export function parseZatcaEnvironment(value: unknown): ZatcaEnvironment {
  if (value === 'developer' || value === 'simulation' || value === 'production') return value;
  throw new BusinessError('بيئة ZATCA غير صالحة', 422);
}

export function assertZatcaEnvironmentAccess(agencyId: string, environment: ZatcaEnvironment) {
  if (environment === 'developer' && !developerZatcaEnabled(agencyId)) {
    throw new ApiAuthError('بيئة المطورين غير متاحة لهذه الوكالة', 403);
  }
  if (environment === 'production' && process.env.VERCEL_ENV === 'preview') {
    throw new ApiAuthError('ربط ZATCA الإنتاجي غير متاح في المعاينة', 403);
  }
}

export const profileKey = (agencyId: string, environment: ZatcaEnvironment) =>
  and(eq(zatcaProfiles.agencyId, agencyId), eq(zatcaProfiles.environment, environment))!;

export async function readZatcaProfile(agencyId: string, environment: ZatcaEnvironment) {
  return readForAgency(agencyId, async tx => {
    const [profile] = await tx.select().from(zatcaProfiles).where(profileKey(agencyId, environment));
    return profile;
  });
}

export async function claimZatcaProfile(agencyId: string, environment: ZatcaEnvironment, completing: boolean) {
  return withAgencyContext(agencyId, async tx => {
    const [agency] = await tx.select().from(agencies).where(eq(agencies.id, agencyId));
    if (!agency) throw new BusinessError('الوكالة غير موجودة', 404);
    await tx.insert(zatcaProfiles).values({ agencyId, environment }).onConflictDoNothing();
    const [profile] = await tx.select().from(zatcaProfiles).where(profileKey(agencyId, environment)).for('update');
    if (!profile) throw new BusinessError('تعذّر تحميل إعدادات ZATCA', 500);
    if (profile.operationSince && Date.now() - profile.operationSince.getTime() < 120_000) {
      throw new BusinessError('تجري عملية تأهيل لهذه البيئة. أعد المحاولة بعد اكتمالها.', 409);
    }
    if (profile.status === 'production') throw new BusinessError('هذه البيئة مؤهلة بالفعل', 409);
    if (completing && (profile.status !== 'compliance' || !profile.credentials || !profile.vatNumber)) {
      throw new BusinessError('اطلب شهادة الامتثال لهذه البيئة أولًا', 422);
    }
    if (!completing && profile.status === 'compliance') {
      throw new BusinessError('أكمل التأهيل باستخدام شهادة الامتثال الحالية', 409);
    }
    const operation = crypto.randomUUID();
    await tx.update(zatcaProfiles).set({
      operation, operationSince: new Date(), errorMessage: null,
      ...(completing ? {} : { status: 'pending_otp' as const }),
    }).where(profileKey(agencyId, environment));
    return { agency, profile, operation };
  });
}

export async function finishZatcaProfile(input: {
  agencyId: string; uid: string; environment: ZatcaEnvironment; operation: string;
  stage: 'compliance' | 'final'; fields: Partial<typeof zatcaProfiles.$inferInsert>;
  activate?: boolean; messages?: ZatcaDeveloperResult['messages'];
}) {
  const { agencyId, uid, environment, operation, stage, fields, activate, messages } = input;
  return withAgencyContext(agencyId, async tx => {
    if (activate && environment !== 'developer') {
      await tx.select({ id: agencies.id }).from(agencies).where(eq(agencies.id, agencyId)).for('update');
    }
    const [row] = await tx.update(zatcaProfiles).set({
      ...fields, operation: null, operationSince: null,
    }).where(and(profileKey(agencyId, environment), eq(zatcaProfiles.operation, operation))).returning({ agencyId: zatcaProfiles.agencyId });
    if (!row) throw new BusinessError('انتهت صلاحية محاولة التأهيل. حدّث حالة البيئة.', 409);
    if (activate && environment !== 'developer') {
      await tx.update(agencies).set({ zatcaEnvironment: environment }).where(eq(agencies.id, agencyId));
    }
    await tx.insert(auditLog).values({
      id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'zatca_profile', resourceId: environment,
      after: { environment, stage, status: fields.status, result: fields.errorMessage ? 'error' : 'success',
        ...(messages?.length ? { codes: messages.map(message => message.code).filter(Boolean) } : {}) },
    });
  });
}

export function inspectZatcaCertificate(token: string, privateKeyPem: string) {
  const pem = decodeCsid(token);
  const certificate = new X509Certificate(pem);
  return { pem, expiry: new Date(certificate.validTo), matchesKey: certificate.checkPrivateKey(createPrivateKey(privateKeyPem)) };
}

export function readZatcaCertificate(token: string, privateKeyPem: string) {
  const { pem, expiry, matchesKey } = inspectZatcaCertificate(token, privateKeyPem);
  if (!matchesKey) {
    throw new BusinessError('الشهادة المستلمة لا تطابق طلب التأهيل', 422);
  }
  return { pem, expiry };
}

export function zatcaMessages(result: Partial<ZatcaInvoiceSubmitResponse> | null | undefined, secrets: string[] = []) {
  const validation = result?.validationResults;
  const clean = (input: unknown) => {
    if (typeof input !== 'string') return '';
    const redacted = secrets.reduce((value, secret) => secret ? value.replaceAll(secret, '[redacted]') : value, input);
    return redacted.replace(/[A-Za-z0-9+/=]{40,}/g, '[redacted]').replace(/[\u0000-\u001f]/g, ' ').slice(0, 600);
  };
  return ([
    ['error', validation?.errorMessages], ['warning', validation?.warningMessages], ['info', validation?.infoMessages],
  ] as const).flatMap(([level, messages]) => Array.isArray(messages)
    ? messages.slice(0, 20).map(row => ({ level, code: clean(row?.code), message: clean(row?.message) }))
      .filter(row => row.code || row.message)
    : []);
}

export function describeZatcaFailure(error: unknown) {
  if (error instanceof ZatcaGatewayError) return error.malformedResponse
    ? 'أعادت بوابة ZATCA استجابة غير قابلة للقراءة (HTTP ' + error.status + ').'
    : 'أعادت بوابة ZATCA خطأ HTTP ' + error.status;
  if (error instanceof BusinessError) return error.message;
  if (error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name)) {
    return 'تعذّر الاتصال ببوابة ZATCA أو انتهت مهلة الطلب.';
  }
  return 'تعذّر إكمال الطلب. تحقّق من إعدادات البيئة وشهادة الربط.';
}

export function zatcaFailureDiagnostic(error: unknown) {
  const safeCode = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_]{2,70}$/.test(value) ? value : undefined;
  const failure = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;
  return { errorName: safeCode(failure?.name), errorCode: safeCode(failure?.code), transportCode: safeCode(failure?.cause?.code),
    ...(error instanceof ZatcaGatewayError ? { upstreamHttp: error.status, malformedResponse: error.malformedResponse } : {}) };
}
