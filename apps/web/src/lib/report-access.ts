import { and, eq, inArray, sql } from 'drizzle-orm';
import { readForAgency } from './db-context';
import { agencies, agencyFeatures } from './schema';
import { ApiAuthError, assertRole, verifyAuth, ROLES_MANAGER_UP, ROLES_ACCOUNTANT_UP } from './api-auth';

// verifyAuth checks the user's section (reports, or accounting for trial balance).
// Agency revocations apply to both entry points, including owners and admins.
export async function requireReportAccess(request: Request, level: 'standard' | 'manager' = 'standard') {
  const claims = await verifyAuth(request, { currentIdentity: true });
  const { agencyId, role } = claims;
  if (!agencyId) throw new ApiAuthError('يلزم تحديد الوكالة لعرض التقرير', 403);
  assertRole(role, level === 'manager' ? [...ROLES_MANAGER_UP] : [...ROLES_ACCOUNTANT_UP]);

  // One statement for both feature keys. Never treat an unavailable lookup
  // as an empty set of revocations.
  const [agency] = await readForAgency(agencyId, tx => tx.select({
    status: agencies.subscriptionStatus,
    trialElapsed: sql<boolean>`${agencies.subscriptionStatus} = 'trial' AND ${agencies.trialEndDate} IS NOT NULL AND ${agencies.trialEndDate} <= CURRENT_TIMESTAMP`,
    blocked: agencyFeatures.featureKey,
  }).from(agencies).leftJoin(agencyFeatures, and(
    eq(agencyFeatures.agencyId, agencies.id),
    inArray(agencyFeatures.featureKey, ['reports', 'financial_reports']),
    eq(agencyFeatures.overrideType, 'revoke'),
  )).where(eq(agencies.id, agencyId)).limit(1)).catch(() => {
    throw new ApiAuthError('تعذر التحقق من صلاحية التقارير مؤقتاً', 503);
  });
  if (!agency || agency.blocked || agency.trialElapsed || ['expired', 'suspended', 'past_due', 'cancelled'].includes(agency.status ?? '')) {
    throw new ApiAuthError('التقارير المالية غير متاحة لهذه الوكالة', 403);
  }
  return claims;
}
