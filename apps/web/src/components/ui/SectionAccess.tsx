'use client';

import { useRef, type ReactNode } from 'react';
import { useAuth } from '@masarat/firebase';
import { AppLoadingState } from '@/components/ui/AppLoadingState';
import { useLocale } from 'next-intl';
import { useSubscription } from '@/providers/SubscriptionProvider';
import type { FeatureKey } from '@/lib/plan-features';

export function AccessDenied() {
  const locale = useLocale();
  return <p role="alert">{locale === 'ar'
    ? 'لا تملك صلاحية الوصول إلى هذه الصفحة'
    : 'You do not have permission to access this page'}</p>;
}

export function SectionAccess({ feature, children, fallback }: { feature: FeatureKey; children: ReactNode; fallback?: ReactNode }) {
  const { isLoading, canAccess, accountStatusUnavailable, preserveDrafts } = useSubscription();
  const { user } = useAuth();
  const identity = user ? JSON.stringify([user.uid, user.agencyId, user.claims?.role]) : null;
  const grantScope = identity ? JSON.stringify([identity, feature]) : null;
  const granted = useRef<string | null>(null);
  const locale = useLocale();
  const allowed = !isLoading && canAccess(feature);
  const retained = !!identity && granted.current === grantScope && accountStatusUnavailable && preserveDrafts;
  if (allowed) granted.current = grantScope;
  else if (!retained) granted.current = null;
  if (isLoading && !retained) return <AppLoadingState locale={locale} />;
  // Same keyed subtree survives a transient outage, but is not visible,
  // focusable or interactive. Never mount an unauthorized initial page.
  return allowed || retained
    ? <div key={identity} hidden={!allowed}>{children}</div>
    : fallback === undefined ? <AccessDenied /> : <>{fallback}</>;
}
