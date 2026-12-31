'use client';

import { isPublicInformationPath } from '@/lib/public-information';
import { AppLoadingState } from '@/components/ui/AppLoadingState';
import type { ReactNode } from 'react';
import { useEffect } from 'react';
import { resetAuthSync, syncAuthSession } from '@/lib/auth-sync-session';
import { notifyDataChange } from '@/lib/data-refresh';
import { useRouter, usePathname } from 'next/navigation';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';

interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const isAr = (pathname?.split('/')[1] ?? 'ar') === 'ar';

  const isAuthPage = pathname?.includes('/login')
                  || pathname?.includes('/register')
                  || pathname?.includes('/reset-password')
                  || pathname?.includes('/action');   // /auth/action (password reset) and /action (email verify)

  // /admin handles its own auth + 403 logic — don't redirect away from it
  const isStandalonePage = pathname?.includes('/admin');

  // The public marketing/landing page is the bare locale root (e.g. /ar, /en).
  const isLandingPage = (pathname ?? '').split('/').filter(Boolean).length <= 1 || isPublicInformationPath(pathname||'');

  // Coalesce remounts inside one document. This flag never bypasses the
  // account/subscription guard or any server-side authorization check.
  const syncIdentity = user ? JSON.stringify([user.uid, user.agencyId, user.claims?.role,
    (user.claims as unknown as { auth_time?: number }).auth_time]) : null;
  useEffect(() => {
    if (!user || !syncIdentity) { if (!loading) resetAuthSync(); return; }
    void syncAuthSession(syncIdentity,
      () => apiFetch<{ agencyCreated?: boolean; userCreated?: boolean }>('/api/auth/sync', { method: 'POST' }),
      () => notifyDataChange('/api/settings', 'PATCH'),
    ).catch(() => { /* Retry on the next mount; never mark a failed sync as done. */ });
  }, [syncIdentity, user, loading]);

  useEffect(() => {
    if (loading) return;

    if (!user && !isAuthPage && !isStandalonePage && !isLandingPage) {
      // Extract locale from pathname (e.g., /ar/dashboard → ar)
      const locale = pathname?.split('/')[1] ?? 'ar';
      router.push(`/${locale}/login`);
    }

    if (user && isAuthPage) {
      const locale = pathname?.split('/')[1] ?? 'ar';
      router.push(`/${locale}/dashboard`);
    }
  }, [user, loading, isAuthPage, isStandalonePage, isLandingPage, pathname, router]);

  // Block render while auth state is resolving — prevents dashboard flash
  if (loading) {
    return <AppLoadingState locale={isAr ? 'ar' : 'en'} fullScreen />;
  }

  // Unauthenticated on protected route: render nothing while redirect fires
  if (!user && !isAuthPage && !isStandalonePage && !isLandingPage) {
    return null;
  }

  return <>{children}</>;
}
