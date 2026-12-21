'use client';

import type { ReactNode } from 'react';
import { useLocale } from 'next-intl';
import { useSubscription } from '@/providers/SubscriptionProvider';
import type { FeatureKey } from '@/lib/plan-features';

export function AccessDenied() {
  const locale = useLocale();
  return <p role="alert">{locale === 'ar'
    ? 'لا تملك صلاحية الوصول إلى هذه الصفحة'
    : 'You do not have permission to access this page'}</p>;
}

export function SectionAccess({ feature, children }: { feature: FeatureKey; children: ReactNode }) {
  const { isLoading, canAccess } = useSubscription();
  if (isLoading) return null;
  return canAccess(feature) ? children : <AccessDenied />;
}
