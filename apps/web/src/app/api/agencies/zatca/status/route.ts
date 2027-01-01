import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { agencies } from '@/lib/schema';
import { readForAgency } from '@/lib/db-context';
import { BusinessError, handleApiError, verifyAuth } from '@/lib/api-auth';
import { developerZatcaEnabled, parseZatcaEnvironment, readZatcaProfile } from '@/lib/zatca-profile';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    const [agency] = await readForAgency(agencyId, tx => tx.select({
      vatNumber: agencies.vatNumber, isVatRegistered: agencies.isVatRegistered, environment: agencies.zatcaEnvironment,
    }).from(agencies).where(eq(agencies.id, agencyId)));
    if (!agency) throw new BusinessError('الوكالة غير موجودة', 404);
    const devAvailable = developerZatcaEnabled(agencyId) && ['owner', 'admin'].includes(role);
    const environment = parseZatcaEnvironment(new URL(request.url).searchParams.get('environment') ?? agency.environment);
    if (environment === 'developer' && !devAvailable) throw new BusinessError('بيئة المطورين غير متاحة', 403);
    const profile = await readZatcaProfile(agencyId, environment);
    const status = profile?.status ?? 'not_started';
    const expiry = profile?.certificateExpiry;
    const daysUntilExpiry = expiry ? Math.floor((expiry.getTime() - Date.now()) / 86_400_000) : null;
    return NextResponse.json({
      status, environment, devAvailable, enabledProduction: process.env.VERCEL_ENV !== 'preview',
      onboardedAt: profile?.onboardedAt ?? null, errorMessage: profile?.errorMessage ?? null,
      hasCertificate: !!profile?.credentials?.certificate, certificateExpiry: expiry ?? null, daysUntilExpiry,
      certWarning: daysUntilExpiry !== null && daysUntilExpiry <= 30 ? 'شهادة ZATCA تحتاج إلى تجديد' : null,
      vatNumber: environment === 'developer' ? profile?.vatNumber ?? null : profile?.vatNumber ?? agency.vatNumber,
      isVatRegistered: agency.isVatRegistered, isReady: status === 'production', isComplianceMode: status === 'compliance',
    }, {headers: {'Cache-Control': 'private, no-store', Vary: 'Authorization'}});
  } catch (err) {
    return handleApiError(err, 'zatca_status_failed');
  }
}
