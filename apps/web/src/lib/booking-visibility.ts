import { userHasFeature } from './user-permissions';
import type { FeatureKey } from './plan-features';

export function bookingVisibility(role: string | null | undefined, permissions: FeatureKey[] | null) {
  return {
    finance: ['accounting', 'reports', 'supplier_payments'].some(feature => userHasFeature(role, permissions, feature as FeatureKey)),
    suppliers: userHasFeature(role, permissions, 'suppliers') || userHasFeature(role, permissions, 'supplier_payments'),
  };
}

/** Remove private costs from nested legacy details as well as canonical columns. */
export function presentBookingData<T>(data: T, access: { finance: boolean; suppliers: boolean }): T {
  if (access.finance && access.suppliers) return data;
  function clean(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== 'object' || value instanceof Date) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) =>
      (access.finance || !/cost|profit|commission|margin|serviceFee|journalEntry/i.test(key)) &&
      (access.suppliers || !/supplier/i.test(key))).map(([key, item]) => [key, clean(item)]));
  }
  return clean(data) as T;
}
