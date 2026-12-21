import { NextResponse } from 'next/server';
import { ensureAdminApp } from '@/lib/firebase-admin';
import type { Tx } from '@/lib/db';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { agencies, auditLog, users } from '@/lib/schema';
import { eq, count } from 'drizzle-orm';
import { checkRateLimit, getClientIp } from '@/lib/rate-limit';
import { sanitizePermissions, presetFeatures } from '@/lib/user-permissions';
import { verifyAuth, assertRole, ApiAuthError, ROLES_ADMIN_ONLY } from '@/lib/api-auth';

const EMAIL_RE  = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_NAME  = 100;
const MAX_EMAIL = 254;
type UserRole = 'admin' | 'agent' | 'accountant' | 'viewer';

interface InviteUserRequest {
  email:        string;
  nameAr:       string;
  nameEn?:      string;
  mobile?:      string;
  role:         UserRole;
  permissions?: string[];   // section-level grants (ignored for admin = full access)
}

class InviteSeatLimitError extends Error {
  constructor(readonly maxUsers: number) {
    super(`وصلت للحد الأقصى المسموح به (${maxUsers} مستخدمين). تواصل مع إدارة النظام لزيادة الحد.`);
  }
}

async function requireInviteSeat(tx: Tx, agencyId: string) {
  const [agency] = await tx.select({ maxUsers: agencies.maxUsers })
    .from(agencies).where(eq(agencies.id, agencyId)).for('update');
  if (!agency) throw new ApiAuthError('حساب الوكالة غير موجود', 403);

  const [{ total }] = await tx.select({ total: count() })
    .from(users).where(eq(users.agencyId, agencyId));
  if (total >= agency.maxUsers) throw new InviteSeatLimitError(agency.maxUsers);
}

export async function GET(request: Request) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    const invitees = await readForAgency(agencyId, tx => tx.select({ id: users.id, active: users.isActive, invitedBy: users.invitedBy })
      .from(users).where(eq(users.agencyId, agencyId)));
    if (!invitees.length) return NextResponse.json({ statuses: {}, roles: {} });

    ensureAdminApp();
    const { getAuth } = await import('firebase-admin/auth');
    const auth = getAuth();
    const statuses: Record<string, 'pending' | 'activated' | 'disabled'> = {};
    const roles: Record<string, string> = {};
    for (let offset = 0; offset < invitees.length; offset += 100) {
      const batch = invitees.slice(offset, offset + 100);
      const { users: records } = await auth.getUsers(batch.map(({ id }) => ({ uid: id })));
      const byId = new Map(records.map(record => [record.uid, record]));
      for (const invitee of batch) {
        const record = byId.get(invitee.id);
        if (record?.customClaims?.agencyId !== agencyId) continue;
        if (typeof record.customClaims.role === 'string') roles[invitee.id] = record.customClaims.role;
        if (invitee.invitedBy) {
          statuses[invitee.id] = !invitee.active || record.disabled ? 'disabled'
            : record.metadata.lastSignInTime ? 'activated' : 'pending';
        }
      }
    }
    return NextResponse.json({ statuses, roles }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'تعذر التحقق من حالة الدعوات' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = await checkRateLimit(ip, 'invite');
  if (!rl.success) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  let firebaseUid: string | null = null;

  try {
    const { agencyId: callerAgency, role: callerRole, uid: callerUid } = await verifyAuth(request);
    assertRole(callerRole, [...ROLES_ADMIN_ONLY]);

    ensureAdminApp();
    const { getAuth } = await import('firebase-admin/auth');
    const auth = getAuth();

    const body  = await request.json() as InviteUserRequest;
    const { nameAr, nameEn, mobile, role } = body;
    const email = body.email?.trim().toLowerCase();

    const VALID_ROLES: UserRole[] = ['admin', 'agent', 'accountant', 'viewer'];
    if (!email || !EMAIL_RE.test(email) || email.length > MAX_EMAIL)
      return NextResponse.json({ error: 'البريد الإلكتروني غير صالح' }, { status: 400 });
    if (!nameAr?.trim())
      return NextResponse.json({ error: 'اسم المستخدم مطلوب' }, { status: 400 });
    if (nameAr.trim().length > MAX_NAME)
      return NextResponse.json({ error: `الاسم يجب أن لا يتجاوز ${MAX_NAME} حرفاً` }, { status: 400 });
    if (!VALID_ROLES.includes(role))
      return NextResponse.json({ error: 'الدور المحدد غير صالح' }, { status: 400 });

    await withAgencyContext(callerAgency, tx => requireInviteSeat(tx, callerAgency));

    try {
      await auth.getUserByEmail(email);
      return NextResponse.json({ error: 'هذا البريد الإلكتروني مسجّل مسبقاً في النظام' }, { status: 409 });
    } catch (err: unknown) {
      if ((err as { code?: string }).code !== 'auth/user-not-found') throw err;
    }

    const userRecord = await auth.createUser({
      email,
      displayName: nameAr.trim(),
      emailVerified: false,
    });
    firebaseUid = userRecord.uid;

    // Map extended roles to db role (admin|staff)
    const dbRole = role === 'admin' ? 'admin' : 'staff';
    await auth.setCustomUserClaims(userRecord.uid, { agencyId: callerAgency, role });

    // Section-level permissions. Admins get full access (null). For other roles,
    // use the admin's explicit selection, falling back to the role preset.
    const permissions = role === 'admin'
      ? null
      : JSON.stringify(
          body.permissions !== undefined
            ? sanitizePermissions(body.permissions)
            : presetFeatures(role),
        );

    const setupLink = await auth.generatePasswordResetLink(email);

    await withAgencyContext(callerAgency, async tx => {
      // Another invitation can take the seat while Firebase prepares the link.
      // Recheck under the agency lock and hold it until the user row is inserted.
      await requireInviteSeat(tx, callerAgency);
      await tx.insert(users).values({
        id: userRecord.uid,
        agencyId: callerAgency,
        email,
        nameAr: nameAr.trim(),
        nameEn: nameEn?.trim() || nameAr.trim(),
        role: dbRole,
        permissions,
        isActive: true,
        invitedBy: callerUid,
      });
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId: callerAgency, userId: callerUid,
        action: 'create', resource: 'invitation', resourceId: userRecord.uid, after: { role },
      });
    });

    return NextResponse.json({ userId: userRecord.uid, setupLink });
  } catch (err: unknown) {
    if (firebaseUid) {
      const { getAuth } = await import('firebase-admin/auth');
      await getAuth().deleteUser(firebaseUid).catch(() => {});
    }
    if (err instanceof InviteSeatLimitError) {
      return NextResponse.json({
        error: err.message,
        code: 'INVITE_SEAT_LIMIT',
        maxUsers: err.maxUsers,
      }, { status: 403 });
    }
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error(JSON.stringify({ event: 'auth_invite_failed', error: (err as Error).message ?? String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
