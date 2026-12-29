import { effectiveSubscriptionStatus, AGENCY_BLOCKED_MESSAGE, FEATURE_REVOKED_MESSAGE } from './subscription-state';
import { ensureAdminApp } from './firebase-admin';
import { setTenantContext } from './tenant-context';
import { agencyModuleAllowsFeature, featureForPath, userHasFeature, parseEnabledModules, parsePermissions, type FeatureKey } from './user-permissions';

export interface AccountContext {
  agency: {
    nameAr: string; nameEn: string | null; subscriptionStatus: string; plan: string;
    trialEndDate: Date | null; subscriptionEndDate: Date | null; maxUsers: number; enabledModules: string | null;
  };
  overrides: { featureKey: string; overrideType: string }[];
}

export interface AuthClaims {
  uid: string;
  agencyId: string;
  role: string;
  /** Section-level grants. null = role preset for legacy users; admins bypass. */
  permissions: FeatureKey[] | null;
  enabledModules?: string[] | null;
  revokedFeatures?: FeatureKey[];
  /** Request-local projection, never a cached authorization decision. */
  accountContext?: AccountContext;
}

export class ApiAuthError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = 'ApiAuthError';
  }
}

/** Business rule violation — returns 4xx to the client, never logged as a server error. */
export class BusinessError extends Error {
  constructor(message: string, public readonly status: number = 400) {
    super(message);
    this.name = 'BusinessError';
  }
}

/** Standard catch block for all API routes. */
export function handleApiError(err: unknown, event: string): Response {
  if (err instanceof ApiAuthError) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: err.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (err instanceof BusinessError) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: err.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  console.error(JSON.stringify({ event, error: String(err) }));
  return new Response(JSON.stringify({ error: 'خطأ في الخادم' }), {
    status: 500,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Read super-admin email from env only — no hardcoded fallback.
// Set SUPER_ADMIN_EMAIL in your environment; leave it unset on purpose if
// you don't want a super-admin bypass (e.g., per-tenant deployments).
function getSuperAdminEmail(): string | undefined {
  return process.env['SUPER_ADMIN_EMAIL'] ?? undefined;
}

export async function verifyAuth(request: Request, options?: { currentIdentity?: boolean; accountStatusOnly?: boolean; accountContext?: boolean }): Promise<AuthClaims> {
  ensureAdminApp();
  const authHeader = request.headers.get('Authorization') ?? '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) throw new ApiAuthError('يجب تسجيل الدخول أولاً', 401);

  const { getAuth } = await import('firebase-admin/auth');
  let decoded: Awaited<ReturnType<ReturnType<typeof getAuth>['verifyIdToken']>>;
  try {
    decoded = await getAuth().verifyIdToken(token);
  } catch {
    throw new ApiAuthError('رمز المصادقة غير صالح أو منتهي الصلاحية', 401);
  }
  const agencyId = decoded['agencyId'] as string | undefined;

  const superAdminEmail = getSuperAdminEmail();
  const isSuperAdmin = !!superAdminEmail && decoded.email === superAdminEmail;
  if (!agencyId && !isSuperAdmin) throw new ApiAuthError('يجب تسجيل الدخول أولاً', 401);

  // Block suspended / expired / deactivated agencies and users from all API
  // access. Authorization is fail-closed: if the database cannot confirm the
  // account, the request is rejected with 503 instead of receiving legacy full
  // access. Super-admin remains exempt from tenant account lookups.
  let permissions: FeatureKey[] | null = null;
  let enabledModules: string[] | null = null;
  let revokedFeatures: FeatureKey[] = [];
  let accountContext: AccountContext | undefined;

  if (agencyId && !isSuperAdmin) {
    let ag: { isActive: boolean | null; subscriptionStatus: string | null; enabledModules: string | null; trialEndDate?: Date | null; subscriptionEndDate?: Date | null } | undefined;
    let userRow: { agencyId: string; permissions: string | null; isActive: boolean | null } | undefined;
    try {
      const { readForAgency } = await import('./db-context');
      const { agencies, users, agencyFeatures } = await import('./schema');
      const { and, eq } = await import('drizzle-orm');
      const [agRes, userRes, overrides] = await readForAgency(agencyId, async tx => {
        const agencyRows = await tx.select({ isActive: agencies.isActive, subscriptionStatus: agencies.subscriptionStatus, enabledModules: agencies.enabledModules, trialEndDate: agencies.trialEndDate, subscriptionEndDate: agencies.subscriptionEndDate,
          ...(options?.accountContext ? { nameAr: agencies.nameAr, nameEn: agencies.nameEn, plan: agencies.plan, maxUsers: agencies.maxUsers } : {}),
        })
          .from(agencies).where(eq(agencies.id, agencyId)).limit(1);
        const userRows = await tx.select({ agencyId: users.agencyId, permissions: users.permissions, isActive: users.isActive })
          .from(users)
          .where(and(eq(users.id, decoded.uid), eq(users.agencyId, agencyId)))
          .limit(1);
        const featureRows = await tx.select({ featureKey: agencyFeatures.featureKey, overrideType: agencyFeatures.overrideType })
          .from(agencyFeatures).where(eq(agencyFeatures.agencyId, agencyId));
        return [agencyRows, userRows, featureRows] as const;
      });
      ag = agRes[0];
      userRow = userRes[0];
      if (options?.accountContext && ag) {
        const row = agRes[0]!;
        accountContext = { agency: {
          nameAr: row.nameAr ?? '', nameEn: row.nameEn ?? null, plan: row.plan ?? '', maxUsers: row.maxUsers ?? 5,
          subscriptionStatus: row.subscriptionStatus, enabledModules: row.enabledModules,
          trialEndDate: row.trialEndDate, subscriptionEndDate: row.subscriptionEndDate,
        }, overrides };
      }
      revokedFeatures = overrides.filter(row => row.overrideType === 'revoke').map(row => row.featureKey as FeatureKey);
    } catch (err) {
      console.error(JSON.stringify({ event: 'authorization_lookup_failed', agencyId, error: String(err) }));
      throw new ApiAuthError('تعذر التحقق من صلاحية الحساب مؤقتاً', 503);
    }
    if (!ag) {
      throw new ApiAuthError('حساب الوكالة غير موجود — يرجى التواصل مع الدعم', 403);
    }
    const statusPortal = options?.accountStatusOnly && request.method === 'GET' && new URL(request.url).pathname === '/api/auth/account-status';
    if (!statusPortal && ['suspended', 'expired'].includes(effectiveSubscriptionStatus(ag))) {
      throw new ApiAuthError(AGENCY_BLOCKED_MESSAGE, 403);
    }
    if (!userRow) {
      throw new ApiAuthError('حساب المستخدم غير موجود في هذه الوكالة — يرجى التواصل مع المدير', 403);
    }
    // A deactivated user keeps a valid Firebase token until it expires; block
    // them here so disabling a user takes effect on the next request.
    if (userRow.isActive === false) {
      throw new ApiAuthError('تم تعطيل حسابك — يرجى التواصل مع مدير الوكالة', 403);
    }
    permissions = parsePermissions(userRow.permissions);
    enabledModules = parseEnabledModules(ag.enabledModules);
  }

  // Retained for this async chain. Callers must explicitly scope their own work.
  if (agencyId) setTenantContext(agencyId);

  const role = (decoded['role'] as string) ?? (isSuperAdmin ? 'owner' : 'agent');

  // ── Section-level authorization gate ──
  // Map this request's path to the feature it belongs to and deny access (403)
  // if the user lacks it. Super-admins bypass; common/infra routes resolve to a
  // null feature and stay open. This is the central enforcement point — every
  // protected route calls verifyAuth, so no route can silently skip the check.
  if (agencyId && !isSuperAdmin) {
    const { feature } = featureForPath(new URL(request.url).pathname);
    if (feature && revokedFeatures.includes(feature)) {
      throw new ApiAuthError(FEATURE_REVOKED_MESSAGE, 403);
    }
    if (feature && !userHasFeature(role, permissions, feature)) {
      throw new ApiAuthError('ليس لديك صلاحية للوصول لهذا القسم', 403);
    }
    if (feature && !agencyModuleAllowsFeature(enabledModules, feature)) {
      throw new ApiAuthError('وحدة المحاسبة معطّلة لهذه الوكالة', 403);
    }
  }

  // Extended roles are stored in Firebase claims. The local users.role
  // column groups managers and accountants under staff. A token minted
  // before a role or agency change cannot authorize a financial report.
  if (options?.currentIdentity) {
    const current = await getAuth().getUser(decoded.uid).catch((error: unknown) => {
      if ((error as { code?: string })?.code === 'auth/user-not-found') {
        throw new ApiAuthError('حساب المستخدم غير متاح', 403);
      }
      throw new ApiAuthError('تعذر التحقق من صلاحية المستخدم مؤقتاً', 503);
    });
    if (current.disabled || !agencyId || current.customClaims?.agencyId !== agencyId ||
        current.customClaims?.role !== role) {
      throw new ApiAuthError('تغيرت صلاحيات الحساب، أعد تسجيل الدخول', 403);
    }
  }

  return {
    uid:     decoded.uid,
    agencyId: agencyId ?? '',
    role,
    permissions,
    enabledModules,
    revokedFeatures,
    ...(accountContext ? { accountContext } : {}),
  };
}

/**
 * Throws 403 if the authenticated user's role is not in the `allowed` set.
 *
 * Role hierarchy (most → least privileged):
 *   owner → admin → manager → accountant → staff → viewer → agent
 *
 * Usage:
 *   const { role, agencyId } = await verifyAuth(request);
 *   assertRole(role, ['admin', 'owner', 'manager']);
 */
export function assertRole(role: string, allowed: string[]): void {
  if (!allowed.includes(role)) {
    throw new ApiAuthError('ليس لديك صلاحية لهذه العملية', 403);
  }
}

// Pre-defined role sets for common permission levels
export const ROLES_ADMIN_ONLY    = ['owner', 'admin'] as const;
export { ROLES_MANAGER_UP } from './user-permissions';
export const ROLES_ACCOUNTANT_UP = ['owner', 'admin', 'manager', 'accountant'] as const;
export const ROLES_STAFF_UP      = ['owner', 'admin', 'manager', 'accountant', 'staff'] as const;
// Anyone who can create operational records (bookings). Agents are the least
// privileged role that still performs data-entry, so this set includes all roles
// above viewer plus the agent role itself.
export const ROLES_AGENT_UP      = ['owner', 'admin', 'manager', 'accountant', 'staff', 'agent'] as const;

/** Secondary sections in common endpoints must obey agency overrides as well. */
export function authCanAccessFeature(auth: AuthClaims, feature: FeatureKey): boolean {
  return !auth.revokedFeatures?.includes(feature) && agencyModuleAllowsFeature(auth.enabledModules ?? null, feature) && userHasFeature(auth.role, auth.permissions, feature);
}
