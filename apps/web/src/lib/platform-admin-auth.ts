import { ensureAdminApp } from './firebase-admin';
import { beginRequestScope } from './tenant-context';

function productionIdentity() {
  const credential = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const credentialProject = credential ? (JSON.parse(credential) as { project_id?: string }).project_id : undefined;
  return process.env.VERCEL_ENV === 'production'
    || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID === 'masarat-erp-production'
    || credentialProject === 'masarat-erp-production';
}

export function requiresBoundPlatformAdminIdentity() {
  return !!process.env.SUPER_ADMIN_UID || productionIdentity();
}

/** A signed-claim match is only a candidate; live verification is still required. */
export function matchesPlatformAdminIdentity(claims: { uid: string; email?: string; email_verified?: boolean }) {
  const email = process.env.SUPER_ADMIN_EMAIL;
  if (!email || claims.email !== email) return false;
  const uid = process.env.SUPER_ADMIN_UID;
  if (productionIdentity() && !uid) return false;
  return !uid || (claims.uid === uid && claims.email_verified === true);
}

/** Verify the identity without granting a database service scope. */
export async function verifyPlatformAdminIdentity(token: string) {
  const email = process.env.SUPER_ADMIN_EMAIL;
  if (!email) throw new Error('SUPER_ADMIN_EMAIL env var is not configured');
  const uid = process.env.SUPER_ADMIN_UID;
  // Production and candidates using its identity cannot authorize by email
  // alone. Configure the UID only after the owner has verified that account.
  if (productionIdentity() && !uid) throw new Error('SUPER_ADMIN_UID env var is not configured');
  ensureAdminApp();
  const { getAuth } = await import('firebase-admin/auth');
  const auth = getAuth();
  const decoded = await auth.verifyIdToken(token, true).catch(() => { throw new Error('FORBIDDEN'); });
  if (decoded.email !== email) throw new Error('FORBIDDEN');
  if (uid && (decoded.uid !== uid || decoded.email_verified !== true)) throw new Error('FORBIDDEN');
  // Disabling or changing the platform account takes effect without waiting
  // for an already issued token to expire.
  const current = await auth.getUser(decoded.uid).catch((error: unknown) => {
    if ((error as { code?: string })?.code === 'auth/user-not-found') throw new Error('FORBIDDEN');
    throw error;
  });
  if (current.disabled || current.email !== email) throw new Error('FORBIDDEN');
  if (uid && (current.uid !== uid || current.emailVerified !== true)) throw new Error('FORBIDDEN');
  return { ...decoded, email };
}

/** Explicit global administration. Ordinary verifyAuth never grants this scope. */
export async function requirePlatformAdmin(request: Request) {
  const scope = beginRequestScope();
  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new Error('NO_TOKEN');
  const identity = await verifyPlatformAdminIdentity(token);
  scope.authorizeService('platform-admin');
  return identity;
}
