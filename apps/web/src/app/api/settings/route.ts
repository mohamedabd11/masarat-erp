import { getAgencyFeatureOverrides } from '@/lib/feature-access';
import { readForAgency } from '@/lib/db-context';
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { agencies, users } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_MANAGER_UP, ROLES_ADMIN_ONLY } from '@/lib/api-auth';
import { encrypt } from '@/lib/crypto';
import { sanitizeEnabledModules, userHasFeature, type FeatureKey } from '@/lib/user-permissions';
import { validateVatSettings, vatSettingsIssueMessage } from '@/lib/vat-settings';
import { logAudit } from '@/lib/audit';
import { validAgencyLogo } from '@/lib/agency-logo';
import { validateProfileFields } from '@/lib/profile-validation';
import { developerZatcaEnabled, readZatcaProfile } from '@/lib/zatca-profile';

export async function GET(request: Request) {
  try {
    const view = new URL(request.url).searchParams.get('view');
    const { uid, agencyId, role, permissions, accountContext } = await verifyAuth(request, { accountContext: view === 'context' });
    const requiredFeatures: Record<string, FeatureKey[]> = {
      vat: ['bookings', 'invoices'],
      quote: ['quotes'],
      document: ['bookings', 'invoices', 'payments', 'supplier_payments', 'receipt_vouchers'],
    };
    if (!view) assertRole(role, [...ROLES_MANAGER_UP]);
    else if (!['context', 'support'].includes(view) &&
        (!Object.hasOwn(requiredFeatures, view) ||
          !requiredFeatures[view]!.some(feature => userHasFeature(role, permissions, feature)))) {
      throw new ApiAuthError('ليس لديك صلاحية للوصول لهذا القسم', 403);
    }

    // Reuse the same authenticated tenant snapshot. No second agency/feature
    // transaction and no broad agency row (SMTP/ZATCA credentials) on this path.
    if (view === 'context' && accountContext) return NextResponse.json({
      ...accountContext,
      user: { role, permissions: permissions === null ? null : JSON.stringify(permissions) },
    });

    const [agency] = await readForAgency(agencyId, tx =>
      tx.select().from(agencies).where(eq(agencies.id, agencyId)),
    );
    if (!agency) return NextResponse.json({ error: 'وكالة غير موجودة' }, { status: 404 });

    const { nameAr, nameEn, subscriptionStatus, plan, trialEndDate, subscriptionEndDate, maxUsers, enabledModules,
      isVatRegistered, vatNumber, vatRate, defaultQuoteTerms, crNumber, city, addressAr,
      logoUrl, phone, email, contactEmail, contactPhone, contactHours } = agency;

    if (view === 'support') return NextResponse.json({ agency: { nameAr, nameEn, contactEmail, contactPhone, contactHours } });
    if (view === 'context') {
      const overrides = await readForAgency(agencyId, tx => getAgencyFeatureOverrides(agencyId, tx));
      return NextResponse.json({
        overrides,
        agency: { nameAr, nameEn, subscriptionStatus, plan, trialEndDate, subscriptionEndDate, maxUsers, enabledModules },
        user: { role, permissions: permissions === null ? null : JSON.stringify(permissions) },
      });
    }
    if (view === 'vat') return NextResponse.json({ agency: { isVatRegistered, vatNumber, vatRate } });
    if (view === 'quote') return NextResponse.json({ agency: { isVatRegistered, vatRate, defaultQuoteTerms } });
    if (view === 'document') {
      return NextResponse.json({ agency: { nameAr, nameEn, isVatRegistered, vatNumber, vatRate,
        crNumber, city, addressAr, logoUrl, phone, email, contactEmail, contactPhone, contactHours } });
    }

    const mayManageUsers = ROLES_ADMIN_ONLY.some(allowed => role === allowed);
    const allUsers = mayManageUsers
      ? await readForAgency(agencyId, tx => tx.select().from(users).where(eq(users.agencyId, agencyId)))
      : [];

    // Never return secrets to the client: SMTP password + all encrypted ZATCA
    // credentials (CSIDs, secrets, private key). Strip them and surface only
    // booleans indicating whether each integration is configured.
    const {
      smtpPassword:        _smtpPw,
      zatcaComplianceCsid: _zcc,
      zatcaComplianceSecret: _zcs,
      zatcaProductionCsid: _zpc,
      zatcaProductionSecret: _zps,
      zatcaPrivateKey:     _zpk,
      zatcaErrorMessage:  _ze,
      ...safeAgency
    } = agency as typeof agency & Record<string, unknown>;
    const smtpConfigured  = Boolean(agency.smtpHost && agency.smtpUser);
    const zatcaProfile = await readZatcaProfile(agencyId, agency.zatcaEnvironment === 'production' ? 'production' : 'simulation');
    const zatcaConfigured = Boolean(zatcaProfile?.credentials);

    return NextResponse.json({
      agency: { ...safeAgency, smtpConfigured, zatcaConfigured, developerZatcaAvailable: mayManageUsers && developerZatcaEnabled(agencyId) },
      user: { id: uid, role, permissions: permissions === null ? null : JSON.stringify(permissions) },
      users: allUsers,
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);

    const body = await request.json() as Partial<{
      nameAr: string; nameEn: string; phone: string; addressAr: string;
      vatNumber: string; crNumber: string; isVatRegistered: boolean;
      vatRate: number; defaultCurrency: string; logoUrl: string;
      city: string; contactEmail: string; contactPhone: string; contactHours: string;
      defaultQuoteTerms: string;
      // Business-line modules enabled for this agency (string[] of module ids)
      enabledModules: string[];
      // GOSI rates (basis points × 100; e.g. 1200 = 12.00%)
      gosiEmployerRateSaudi: number; gosiEmployeeRateSaudi: number; gosiEmployerRateExpat: number;
      // SMTP — only admin/owner may change
      smtpHost: string; smtpPort: number; smtpUser: string; smtpPassword: string;
      smtpFromName: string; smtpFromEmail: string; smtpEncryption: string;
    }>;

    const profileIssue = validateProfileFields(body);
    if (profileIssue) return NextResponse.json({ error: profileIssue }, { status: 422 });

    // SMTP changes require admin
    const smtpFields = ['smtpHost','smtpPort','smtpUser','smtpPassword','smtpFromName','smtpFromEmail','smtpEncryption'] as const;
    const wantsSmtp  = smtpFields.some(k => body[k] !== undefined);
    if (wantsSmtp) assertRole(role, [...ROLES_ADMIN_ONLY]);

    // GOSI rate changes require admin — they alter statutory liability booked on
    // every subsequent payslip, so they are gated like SMTP credentials.
    const gosiFields = ['gosiEmployerRateSaudi','gosiEmployeeRateSaudi','gosiEmployerRateExpat'] as const;
    const wantsGosi  = gosiFields.some(k => body[k] !== undefined);
    if (wantsGosi) assertRole(role, [...ROLES_ADMIN_ONLY]);

    const vatIssue = validateVatSettings(body);
    if (vatIssue) {
      return NextResponse.json({ error: vatSettingsIssueMessage(vatIssue) }, { status: 400 });
    }
    for (const gf of gosiFields) {
      if (body[gf] !== undefined) {
        const v = body[gf]!;
        if (!Number.isInteger(v) || v < 0 || v > 3000) {
          return NextResponse.json({ error: `${gf}: يجب أن يكون عدداً صحيحاً بين 0 و 3000` }, { status: 400 });
        }
      }
    }

    if (body.smtpEncryption !== undefined && !['tls','ssl','none'].includes(body.smtpEncryption)) {
      return NextResponse.json({ error: 'نوع التشفير غير صالح' }, { status: 400 });
    }
    if (body.logoUrl !== undefined && !validAgencyLogo(body.logoUrl)) {
      return NextResponse.json({ error: 'الشعار يجب أن يكون صورة PNG أو JPEG أو WebP أو GIF حتى 1MB بعد المعالجة، أو رابط HTTPS صالح' }, { status: 400 });
    }

    const ALLOWED = [
      'nameAr','nameEn','phone','addressAr','vatNumber','crNumber','isVatRegistered',
      'vatRate','defaultCurrency','logoUrl','city','contactEmail','contactPhone','contactHours',
      'defaultQuoteTerms',
      ...gosiFields,
      ...smtpFields,
    ] as const;

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    for (const k of ALLOWED) {
      if (body[k] !== undefined) patch[k] = body[k];
    }

    // Business-line modules — validated against the known catalog (core modules
    // are always kept). Stored as a JSON string.
    if (body.enabledModules !== undefined) {
      if (!Array.isArray(body.enabledModules)) return NextResponse.json({ error: 'قائمة الوحدات غير صالحة' }, { status: 422 });
      patch['enabledModules'] = JSON.stringify({ enabled: sanitizeEnabledModules(body.enabledModules) });
    }

    // Encrypt the SMTP password at rest (AES-256-GCM). Empty string clears it.
    if (body.smtpPassword !== undefined) {
      patch['smtpPassword'] = body.smtpPassword ? await encrypt(body.smtpPassword) : null;
    }

    await db.update(agencies).set(patch as Partial<typeof agencies.$inferInsert>).where(eq(agencies.id, agencyId));
    await logAudit({ agencyId, userId: uid, action: 'update', resource: 'agency', resourceId: agencyId,
      after: { changedFields: Object.keys(patch).filter(key => key !== 'updatedAt') } });
    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
