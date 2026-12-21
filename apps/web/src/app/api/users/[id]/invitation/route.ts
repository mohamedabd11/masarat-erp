import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { assertRole, BusinessError, handleApiError, ROLES_ADMIN_ONLY, verifyAuth } from '@/lib/api-auth';
import { withAgencyContext } from '@/lib/db-context';
import { ensureAdminApp } from '@/lib/firebase-admin';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { auditLog, users } from '@/lib/schema';

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    const { success } = await checkRateLimit(getClientIp(request), 'invite');
    if (!success) throw new BusinessError('تم تجاوز الحد المسموح لطلبات الدعوة', 429);
    const body = await request.json() as { action?: unknown } | null;
    if (body?.action !== 'renew' && body?.action !== 'cancel') throw new BusinessError('إجراء الدعوة غير صالح');
    const action = body.action;
    const target = and(eq(users.id, params.id), eq(users.agencyId, agencyId));

    const result = await withAgencyContext(agencyId, async tx => {
      const [user] = await tx.select({ id: users.id, email: users.email, active: users.isActive, invitedBy: users.invitedBy })
        .from(users).where(target).for('update');
      if (!user || !user.invitedBy || user.id === uid) throw new BusinessError('الدعوة غير موجودة', 404);
      if (!user.active) throw new BusinessError('الدعوة معطّلة', 409);

      ensureAdminApp();
      const { getAuth } = await import('firebase-admin/auth');
      const auth = getAuth();
      const record = await auth.getUser(user.id);
      if (record.customClaims?.agencyId !== agencyId || record.email?.toLowerCase() !== user.email.toLowerCase()) {
        throw new BusinessError('تعذّر مطابقة هوية صاحب الدعوة', 409);
      }
      if (record.disabled || record.metadata.lastSignInTime) {
        throw new BusinessError('تجديد الدعوة أو إلغاؤها متاح للدعوات التي لم تُفعّل بعد', 409);
      }

      if (action === 'cancel') {
        await tx.update(users).set({ isActive: false, updatedAt: new Date() }).where(target);
        await auth.updateUser(user.id, { disabled: true });
      }
      const setupLink = action === 'renew' ? await auth.generatePasswordResetLink(user.email) : undefined;
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: action === 'renew' ? 'renew' : 'cancel',
        resource: 'invitation', resourceId: user.id,
      });
      return { status: action === 'renew' ? 'pending' : 'disabled', setupLink };
    });

    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return handleApiError(error, 'user_invitation_action_failed');
  }
}
