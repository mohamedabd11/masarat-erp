import { BusinessError } from '@/lib/api-auth';
import { resumedSubscriptionStatus } from '@/lib/subscription-state';
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { agencies } from '@/lib/schema';
import { TRIAL_DAYS, SUBSCRIPTION_MONTHLY_DAYS, SUBSCRIPTION_YEARLY_DAYS } from '@masarat/accounting';

type AdminAction =
  | 'activate_month'
  | 'activate_year'
  | 'activate_lifetime'
  | 'suspend'
  | 'reactivate'
  | 'expire'
  | 'extend_trial'
  | 'set_max_users';

async function verifySuperAdmin(request: Request) {
  const superAdminEmail = process.env['SUPER_ADMIN_EMAIL'];
  if (!superAdminEmail) throw new Error('SUPER_ADMIN_EMAIL env var is not configured');

  const authHeader = request.headers.get('Authorization') ?? '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) throw new Error('NO_TOKEN');

  const { getAuth } = await import('firebase-admin/auth');
  const decoded = await getAuth().verifyIdToken(token);
  if (decoded.email !== superAdminEmail) throw new Error('FORBIDDEN');
  return decoded;
}

export async function POST(request: Request) {
  try {
    const { ensureAdminApp } = await import('@/lib/firebase-admin');
    ensureAdminApp();
    await verifySuperAdmin(request);

    const body = await request.json() as { agencyId: string; action: AdminAction; value?: number };
    const { agencyId, action, value } = body;

    if (!agencyId || !action) {
      return NextResponse.json({ error: 'agencyId و action مطلوبان' }, { status: 400 });
    }

    const result = await db.transaction(async tx => {
    const [agency] = await tx
      .select({ id: agencies.id, subscriptionStatus: agencies.subscriptionStatus, plan: agencies.plan, isActive: agencies.isActive, trialEndDate: agencies.trialEndDate, subscriptionEndDate: agencies.subscriptionEndDate })
      .from(agencies)
      .where(eq(agencies.id, agencyId)).for('update');

    if (!agency) {
      return NextResponse.json({ error: `الوكالة ${agencyId} غير موجودة` }, { status: 404 });
    }

    const now = new Date();
    let update: Partial<typeof agencies.$inferInsert>;
    let message: string;

    switch (action) {

      case 'activate_month':
        update  = {
          isActive:             true,
          subscriptionStatus:   'active',
          plan:                 'active',
          subscriptionStartsAt: now,
          subscriptionEndDate:  new Date(Date.now() + SUBSCRIPTION_MONTHLY_DAYS * 86_400_000),
          updatedAt:            now,
        };
        message = 'تم تفعيل الاشتراك لمدة شهر ✓';
        break;

      case 'activate_year':
        update  = {
          isActive:             true,
          subscriptionStatus:   'active',
          plan:                 'active',
          subscriptionStartsAt: now,
          subscriptionEndDate:  new Date(Date.now() + SUBSCRIPTION_YEARLY_DAYS * 86_400_000),
          updatedAt:            now,
        };
        message = 'تم تفعيل الاشتراك لمدة سنة ✓';
        break;

      case 'activate_lifetime':
        update  = {
          isActive:             true,
          subscriptionStatus:   'lifetime',
          plan:                 'lifetime',
          subscriptionStartsAt: now,
          subscriptionEndDate:  null,
          trialEndDate:         null,
          updatedAt:            now,
        };
        message = 'تم تفعيل الاشتراك الدائم ♾';
        break;

      case 'extend_trial':
        update  = {
          isActive:           true,
          subscriptionStatus: 'trial',
          plan:               'trial',
          trialEndDate:       new Date(Date.now() + TRIAL_DAYS * 86_400_000),
          updatedAt:          now,
        };
        message = `تم تمديد الفترة التجريبية ${TRIAL_DAYS} يوماً ✓`;
        break;

      case 'suspend':
        update  = { isActive: false, updatedAt: now };
        message = 'تم إيقاف الوكالة';
        break;

      case 'reactivate': {
        if (agency.isActive !== false && agency.subscriptionStatus !== 'suspended') {
          throw new BusinessError('يمكن استئناف الوصول لوكالة موقوفة فقط.', 409);
        }
        const restored = resumedSubscriptionStatus(agency, now);
        if (!restored) throw new BusinessError('لا توجد مدة اشتراك محفوظة. اختر مدة تفعيل صريحة بدلاً من منح اشتراك بلا نهاية.', 409);
        update = { isActive: true, subscriptionStatus: restored, updatedAt: now };
        message = 'تمت استعادة حالة الاشتراك وفق الخطة والتواريخ المحفوظة';
        break;
      }

      case 'expire':
        update  = { subscriptionStatus: 'expired', updatedAt: now };
        message = 'تم تحديد الاشتراك كمنتهٍ';
        break;

      case 'set_max_users': {
        const seats = typeof value === 'number' && value > 0 ? Math.floor(value) : null;
        if (!seats) {
          return NextResponse.json({ error: 'قيمة maxUsers غير صالحة' }, { status: 400 });
        }
        update  = { maxUsers: seats, updatedAt: now };
        message = `تم تحديد الحد الأقصى للمستخدمين إلى ${seats} ✓`;
        break;
      }

      default:
        return NextResponse.json({ error: `إجراء غير معروف: ${action}` }, { status: 400 });
    }

    await tx.update(agencies).set(update).where(eq(agencies.id, agencyId));
    return NextResponse.json({ success: true, message });
    });
    return result;

  } catch (err: unknown) {
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    const msg = (err as Error).message ?? '';
    if (msg === 'NO_TOKEN' || msg === 'FORBIDDEN') {
      return NextResponse.json({ error: 'ممنوع الوصول' }, { status: 403 });
    }
    console.error(JSON.stringify({ event: 'admin_action_failed', error: msg }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
