import { NextResponse } from 'next/server';
import { and, desc, eq, sql } from 'drizzle-orm';
import { clearInvoice, reportInvoice, ZatcaGatewayError } from '@masarat/zatca';
import { assertRole, BusinessError, handleApiError, ROLES_ADMIN_ONLY, verifyAuth } from '@/lib/api-auth';
import { decrypt } from '@/lib/crypto';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { auditLog, zatcaDeveloperDocuments, zatcaProfiles, type ZatcaDeveloperResult } from '@/lib/schema';
import { developerSample, prepareZatcaSample } from '@/lib/zatca-developer-samples';
import { ZATCA_GENESIS_PIH } from '@/lib/zatca-einvoice';
import { assertZatcaEnvironmentAccess, describeZatcaFailure, profileKey, zatcaMessages } from '@/lib/zatca-profile';

export const maxDuration = 40;

export async function GET(request: Request) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    assertZatcaEnvironmentAccess(agencyId, 'developer');
    const id = new URL(request.url).searchParams.get('id');
    const documents = await readForAgency(agencyId, tx => tx.select().from(zatcaDeveloperDocuments)
      .where(and(eq(zatcaDeveloperDocuments.agencyId, agencyId), id ? eq(zatcaDeveloperDocuments.id, id) : undefined))
      .orderBy(desc(zatcaDeveloperDocuments.createdAt)).limit(id ? 1 : 25));
    if (id && !documents.length) throw new BusinessError('مستند الاختبار غير موجود', 404);
    return NextResponse.json({ documents }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return handleApiError(error, 'zatca_developer_list_failed');
  }
}

export async function POST(request: Request) {
  try {
    const { agencyId, uid, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    assertZatcaEnvironmentAccess(agencyId, 'developer');
    const body = await request.json().catch(() => null);
    const kind = body?.kind;
    const invalidAddress = body?.invalidAddress === true;
    if (kind !== 'b2c' && kind !== 'b2b' && kind !== 'credit_note') throw new BusinessError('نوع مستند الاختبار غير صالح', 422);
    if (invalidAddress && kind !== 'b2b') throw new BusinessError('اختبار العنوان متاح للفاتورة القياسية', 422);
    const id = crypto.randomUUID();
    const date = new Date();

    const attempt = await withAgencyContext(agencyId, async tx => {
      const [profile] = await tx.select().from(zatcaProfiles).where(profileKey(agencyId, 'developer')).for('update');
      const credentials = profile?.credentials;
      if (profile?.status !== 'production' || !profile.vatNumber || !credentials?.finalToken || !credentials.finalSecret) {
        return { error: 'أكمل تأهيل بيئة المطورين قبل الإرسال' };
      }
      if (profile.operationSince && Date.now() - profile.operationSince.getTime() < 45_000) {
        return { error: 'يوجد مستند اختبار قيد الإرسال', busy: true };
      }
      const [original] = kind === 'credit_note' ? await tx.select().from(zatcaDeveloperDocuments).where(and(
        eq(zatcaDeveloperDocuments.agencyId, agencyId),
        eq(zatcaDeveloperDocuments.kind, 'b2b'),
        eq(zatcaDeveloperDocuments.vatNumber, profile.vatNumber),
        sql`${zatcaDeveloperDocuments.result}->>'status' in ('submitted','warning')`,
        sql`${zatcaDeveloperDocuments.result}->>'upstreamStatus' = 'CLEARED'`,
      )).orderBy(desc(zatcaDeveloperDocuments.createdAt)).limit(1) : [];
      if (kind === 'credit_note' && !original) {
        return { error: 'أرسل فاتورة قياسية ناجحة في بيئة المطورين أولًا' };
      }
      const icv = profile.invoiceCounter + 1;
      const number = 'DEV-' + String(icv).padStart(6, '0');
      const token = await decrypt(credentials.finalToken);
      const secret = await decrypt(credentials.finalSecret);
      const key = await decrypt(credentials.privateKey);
      const payload = prepareZatcaSample(developerSample({
        id, number, date, vatNumber: profile.vatNumber, business: kind !== 'b2c',
        ...(kind === 'credit_note' && original ? { type: '381', original } : {}), invalidAddress,
      }), profile.lastInvoiceHash ?? ZATCA_GENESIS_PIH, icv, key, credentials.certificate, invalidAddress);

      await tx.update(zatcaProfiles).set({ invoiceCounter: icv, lastInvoiceHash: payload.invoiceHash,
        operation: id, operationSince: date }).where(profileKey(agencyId, 'developer'));
      const [document] = await tx.insert(zatcaDeveloperDocuments).values({
        id, agencyId, number, kind, originalId: original?.id, createdAt: date, vatNumber: profile.vatNumber,
      }).returning();
      return { token, secret, payload, document };
    });

    if ('error' in attempt && attempt.error) {
      await withAgencyContext(agencyId, tx => tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'zatca_submission', resourceId: id,
        after: { environment: 'developer', kind, status: 'skipped', reason: attempt.error },
      }));
      throw new BusinessError(attempt.error, 'busy' in attempt && attempt.busy ? 409 : 422);
    }
    if (!('document' in attempt) || !attempt.document) throw new BusinessError('لم يُنشأ مستند الاختبار', 500);

    let result: ZatcaDeveloperResult;
    const { token, secret, payload, document } = attempt;
    const knownSecrets = [token, secret];
    try {
      const response = kind === 'b2c' ? await reportInvoice(payload, token, secret, 'developer')
        : await clearInvoice(payload, token, secret, 'developer');
      const expected = kind === 'b2c' ? 'REPORTED' : 'CLEARED';
      const remoteState = (kind === 'b2c' ? response.reportingStatus : response.clearanceStatus) ?? response.validationResults?.status;
      const upstreamStatus = typeof remoteState === 'string' && /^[A-Z_]{2,40}$/.test(remoteState) ? remoteState : undefined;
      const validation = response.validationResults?.status;
      const accepted = remoteState === expected && (validation === 'PASS' || validation === 'WARNING');
      const messages = zatcaMessages(response, knownSecrets);
      if (accepted && invalidAddress) messages.push({ level: 'error', code: 'unexpected_acceptance',
        message: 'أعادت بيئة المطورين حالة قبول لسيناريو العنوان الخاطئ. لم يُسجّل المستند كمرسل.' });
      result = { status: accepted ? (invalidAddress ? 'error' : validation === 'WARNING' ? 'warning' : 'submitted')
        : 'rejected', upstreamStatus, messages };
    } catch (error) {
      const messages = error instanceof ZatcaGatewayError ? zatcaMessages(error.response, knownSecrets) : [];
      if (!messages.length) messages.push({ level: 'error', code: error instanceof ZatcaGatewayError ? 'HTTP_' + error.status : 'connection_error',
        message: describeZatcaFailure(error) });
      result = { status: error instanceof ZatcaGatewayError && error.status < 500 ? 'rejected' : 'error', messages };
    }

    await withAgencyContext(agencyId, async tx => {
      await tx.update(zatcaDeveloperDocuments).set({ result }).where(and(
        eq(zatcaDeveloperDocuments.id, document.id), eq(zatcaDeveloperDocuments.agencyId, agencyId),
      ));
      await tx.update(zatcaProfiles).set({ operation: null, operationSince: null })
        .where(and(profileKey(agencyId, 'developer'), eq(zatcaProfiles.operation, id)));
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'zatca_submission', resourceId: id,
        after: { environment: 'developer', documentNumber: document.number, uuid: id, kind,
          result: result.status, upstreamStatus: result.upstreamStatus, codes: result.messages.map(message => message.code).filter(Boolean) },
      });
    });
    return NextResponse.json({ document: { ...document, result } });
  } catch (error) {
    return handleApiError(error, 'zatca_developer_submit_failed');
  }
}
