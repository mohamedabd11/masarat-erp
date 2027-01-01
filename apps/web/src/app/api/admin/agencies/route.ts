import { requirePlatformAdmin } from '@/lib/platform-admin-auth';
import { NextResponse } from 'next/server';
import { eq, count } from 'drizzle-orm';
import { ensureAdminApp } from '@/lib/firebase-admin';
import { effectiveSubscriptionStatus } from '@/lib/subscription-state';
import { db } from '@/lib/db';
import { agencies, users, providerCredentials } from '@/lib/schema';

const verifySuperAdmin = requirePlatformAdmin;

export async function GET(request: Request) {
  try {
    ensureAdminApp();
    await verifySuperAdmin(request);

    const allAgencies = await db.select().from(agencies).orderBy(agencies.createdAt);

    const result = await Promise.all(
      allAgencies.map(async (a) => {
        const [[{ total: userCount }], [{ total: providerCount }]] = await Promise.all([
          db.select({ total: count() }).from(users).where(eq(users.agencyId, a.id)),
          db.select({ total: count() }).from(providerCredentials).where(eq(providerCredentials.agencyId, a.id)).catch(() => [{ total: 0 }]),
        ]);

        return {
          id:                   a.id,
          nameAr:               a.nameAr,
          nameEn:               a.nameEn ?? '',
          contactEmail:         a.email ?? a.contactEmail ?? '',
          subscriptionStatus:   effectiveSubscriptionStatus(a),
          plan:                 a.plan,
          trialEndDate:         a.trialEndDate?.toISOString()          ?? null,
          subscriptionEndDate:  a.subscriptionEndDate?.toISOString()   ?? null,
          trialStartsAt:        a.trialStartsAt?.toISOString()         ?? null,
          subscriptionStartsAt: a.subscriptionStartsAt?.toISOString()  ?? null,
          createdAt:            a.createdAt?.toISOString()             ?? null,
          isActive:             a.isActive,
          maxUsers:             a.maxUsers ?? 5,
          userCount:            userCount  ?? 0,
          providerCount:        providerCount ?? 0,
          isVatRegistered:      a.isVatRegistered,
          isLifetime:           effectiveSubscriptionStatus(a) === 'lifetime',
        };
      }),
    );

    return NextResponse.json({ agencies: result });
  } catch (err: unknown) {
    const msg = (err as Error).message ?? '';
    if (msg === 'NO_TOKEN' || msg === 'FORBIDDEN') {
      return NextResponse.json({ error: 'ممنوع الوصول' }, { status: 403 });
    }
    console.error(JSON.stringify({ event: 'admin_agencies_failed', error: msg }));
    return NextResponse.json({ error: 'خطأ في تحميل البيانات' }, { status: 500 });
  }
}
