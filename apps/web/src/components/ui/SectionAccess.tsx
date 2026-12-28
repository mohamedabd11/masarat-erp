'use client';

import type { ReactNode } from 'react';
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

export function SectionAccess({ feature, children }: { feature: FeatureKey; children: ReactNode }) {
  const { isLoading, canAccess } = useSubscription();
  const locale = useLocale();
  if (isLoading) return <AppLoadingState locale={locale} />;
  return canAccess(feature) ? children : <AccessDenied />;
}
