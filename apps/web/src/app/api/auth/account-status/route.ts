import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { agencies } from '@/lib/schema';
import { readForAgency } from '@/lib/db-context';
import { verifyAuth, handleApiError, BusinessError } from '@/lib/api-auth';
import { effectiveSubscriptionStatus } from '@/lib/subscription-state';
/** Own account metadata remains available when business access is suspended. */
export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request, { accountStatusOnly: true });
    const [agency] = await readForAgency(agencyId, tx => tx.select({ nameAr: agencies.nameAr, nameEn: agencies.nameEn,
      subscriptionStatus: agencies.subscriptionStatus, plan: agencies.plan, isActive: agencies.isActive,
      trialEndDate: agencies.trialEndDate, subscriptionEndDate: agencies.subscriptionEndDate,
    }).from(agencies).where(eq(agencies.id, agencyId)).limit(1));
    if (!agency) throw new BusinessError('الوكالة غير موجودة', 404);
    return NextResponse.json({ agency: { ...agency, subscriptionStatus: effectiveSubscriptionStatus(agency) } }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) { return handleApiError(err, 'account_status_failed'); }
}
