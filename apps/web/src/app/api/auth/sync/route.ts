import { NextResponse } from 'next/server';
import { ensureAdminApp } from '@/lib/firebase-admin';
import { withAgencyContext } from '@/lib/db-context';
import { agencies, users, chartOfAccounts } from '@/lib/schema';
import { and, eq } from 'drizzle-orm';
import { DEFAULT_COA } from '@/lib/default-coa';
import { ApiAuthError } from '@/lib/api-auth';
import { effectiveSubscriptionStatus, AGENCY_BLOCKED_MESSAGE } from '@/lib/subscription-state';

export async function POST(request: Request): Promise<NextResponse> {
  try {
    ensureAdminApp();
    const header = request.headers.get('Authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw new ApiAuthError('يجب تسجيل الدخول أولاً', 401);
    const { getAuth } = await import('firebase-admin/auth');
    const auth = getAuth();
    const decoded = await auth.verifyIdToken(token).catch(() => { throw new ApiAuthError('رمز المصادقة غير صالح أو منتهي الصلاحية', 401); });
    const agencyId = decoded['agencyId'];
    if (typeof agencyId !== 'string' || !agencyId) return NextResponse.json({ synced: false, reason: 'no_agency' });
    // Sync may bootstrap missing legacy records, so verifyAuth (which requires
    // those rows) cannot gate it. Validate the current Firebase identity instead.
    const current = await auth.getUser(decoded.uid).catch((error: { code?: string }) => {
      throw new ApiAuthError(error.code === 'auth/user-not-found' ? 'حساب المستخدم غير متاح' : 'تعذر التحقق من المستخدم مؤقتاً', error.code === 'auth/user-not-found' ? 403 : 503);
    });
    const role = typeof decoded['role'] === 'string' ? decoded['role'] : 'staff';
    if (current.disabled || current.customClaims?.agencyId !== agencyId ||
        (current.customClaims?.role ?? 'staff') !== role) {
      throw new ApiAuthError('تغيرت صلاحيات الحساب، أعد تسجيل الدخول', 403);
    }
    const email = current.email ?? decoded.email ?? '';
    const nameAr = typeof current.customClaims?.name_ar === 'string' ? current.customClaims.name_ar : current.displayName ?? email;
    const nameEn = current.displayName ?? nameAr;
    const result = await withAgencyContext(agencyId, async tx => {
      let [agency] = await tx.select({ id: agencies.id, isActive: agencies.isActive,
        subscriptionStatus: agencies.subscriptionStatus, trialEndDate: agencies.trialEndDate,
        subscriptionEndDate: agencies.subscriptionEndDate }).from(agencies).where(eq(agencies.id, agencyId));
      let agencyCreated = false;
      if (!agency) {
        const inserted = await tx.insert(agencies).values({ id: agencyId, nameAr, nameEn, email,
          plan: 'trial', subscriptionStatus: 'trial', trialEndDate: new Date(Date.now() + 14 * 86400000),
          isActive: true, isVatRegistered: false }).onConflictDoNothing().returning({ id: agencies.id });
        agencyCreated = inserted.length === 1;
        // A concurrent bootstrap may have won. Recheck its current status.
        [agency] = await tx.select({ id: agencies.id, isActive: agencies.isActive,
          subscriptionStatus: agencies.subscriptionStatus, trialEndDate: agencies.trialEndDate,
          subscriptionEndDate: agencies.subscriptionEndDate }).from(agencies).where(eq(agencies.id, agencyId));
      }
      if (!agency || ['suspended', 'expired'].includes(effectiveSubscriptionStatus(agency))) throw new ApiAuthError(AGENCY_BLOCKED_MESSAGE, 403);
      const projection = { id: users.id, agencyId: users.agencyId, email: users.email,
        nameAr: users.nameAr, nameEn: users.nameEn, role: users.role, isActive: users.isActive };
      let [row] = await tx.select(projection).from(users).where(eq(users.id, decoded.uid)).for('update');
      if (row && (row.agencyId !== agencyId || !row.isActive)) throw new ApiAuthError('حساب المستخدم غير متاح في هذه الوكالة', 403);
      let userCreated = false;
      if (!row) {
        const inserted = await tx.insert(users).values({ id: decoded.uid, agencyId, email, nameAr, nameEn, role, isActive: true })
          .onConflictDoNothing().returning(projection);
        userCreated = inserted.length === 1;
        [row] = inserted.length ? inserted : await tx.select(projection).from(users).where(eq(users.id, decoded.uid)).for('update');
        if (!row || row.agencyId !== agencyId || !row.isActive) throw new ApiAuthError('حساب المستخدم غير متاح في هذه الوكالة', 403);
      } else if (row.email !== email || row.nameAr !== nameAr || row.nameEn !== nameEn) {
        // Profile sync is not a role/permission/reactivation operation.
        await tx.update(users).set({ email, nameAr, nameEn, updatedAt: new Date() })
          .where(and(eq(users.id, decoded.uid), eq(users.agencyId, agencyId)));
        row = { ...row, email, nameAr, nameEn };
      }
      const codes = await tx.select({ code: chartOfAccounts.code }).from(chartOfAccounts).where(eq(chartOfAccounts.agencyId, agencyId));
      const existing = new Set(codes.map(account => account.code));
      const missing = DEFAULT_COA.filter(account => !existing.has(account.code));
      if (missing.length) await tx.insert(chartOfAccounts).values(missing.map(account => ({
        id: crypto.randomUUID(), agencyId, code: account.code, nameAr: account.nameAr, nameEn: account.nameEn,
        type: account.type, isSystem: true, level: 1,
      }))).onConflictDoNothing({ target: [chartOfAccounts.agencyId, chartOfAccounts.code] });
      return { synced: true, agencyCreated, userCreated, user: row };
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiAuthError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error(JSON.stringify({ event: 'auth_sync_failed' }));
    return NextResponse.json({ error: 'فشل مزامنة المستخدم' }, { status: 500 });
  }
}
