import { ensureAdminApp } from './firebase-admin';
import { beginRequestScope } from './tenant-context';

/** Explicit global administration. Ordinary verifyAuth never grants this scope. */
export async function requirePlatformAdmin(request: Request) {
  const scope = beginRequestScope();
  const email = process.env.SUPER_ADMIN_EMAIL;
  if (!email) throw new Error('SUPER_ADMIN_EMAIL env var is not configured');
  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) throw new Error('NO_TOKEN');
  ensureAdminApp();
  const { getAuth } = await import('firebase-admin/auth');
  const auth = getAuth();
  const decoded = await auth.verifyIdToken(token).catch(() => { throw new Error('FORBIDDEN'); });
  if (decoded.email !== email) throw new Error('FORBIDDEN');
  // Disabling or changing the platform account takes effect without waiting
  // for an already issued token to expire.
  const current = await auth.getUser(decoded.uid).catch((error: unknown) => {
    if ((error as { code?: string })?.code === 'auth/user-not-found') throw new Error('FORBIDDEN');
    throw error;
  });
  if (current.disabled || current.email !== email) throw new Error('FORBIDDEN');
  scope.authorizeService('platform-admin');
  return { ...decoded, email };
}
