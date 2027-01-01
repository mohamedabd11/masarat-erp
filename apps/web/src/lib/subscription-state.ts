export const AGENCY_BLOCKED_MESSAGE = 'حساب الوكالة موقوف أو انتهى اشتراكه — يرجى التواصل مع الدعم';
export const FEATURE_REVOKED_MESSAGE = 'هذه الميزة معطّلة لوكالتك — تواصل مع إدارة النظام';
interface Subscription { subscriptionStatus: string | null; plan?: string | null; isActive?: boolean | null; trialEndDate?: Date | string | null; subscriptionEndDate?: Date | string | null }
export function effectiveSubscriptionStatus(agency: Subscription, now = new Date()): string {
  if (agency.isActive === false || agency.subscriptionStatus === 'suspended') return 'suspended';
  const status = agency.subscriptionStatus ?? 'trial';
  if (['expired', 'past_due', 'cancelled'].includes(status)) return 'expired';
  if (status === 'lifetime') return status;
  const end = status === 'trial' ? agency.trialEndDate : agency.subscriptionEndDate;
  return end && new Date(end).getTime() <= now.getTime() ? 'expired' : status;
}
/** Suspending changes no entitlement dates; resume never creates a paid term. */
export function resumedSubscriptionStatus(agency: Subscription, now = new Date()): string | null {
  // New suspensions retain the actual pre-suspension status in the row.
  if (agency.isActive === false && agency.subscriptionStatus !== 'suspended') {
    if (agency.subscriptionStatus === 'active' && !agency.subscriptionEndDate) return null;
    if (agency.subscriptionStatus === 'trial' && !agency.trialEndDate) return 'expired';
    return effectiveSubscriptionStatus({ ...agency, isActive: true }, now);
  }
  if (agency.plan === 'lifetime') return 'lifetime';
  if (agency.plan === 'trial') return agency.trialEndDate ? effectiveSubscriptionStatus({ ...agency, isActive: true, subscriptionStatus: 'trial' }, now) : 'expired';
  if (agency.subscriptionEndDate) return effectiveSubscriptionStatus({ ...agency, isActive: true, subscriptionStatus: 'active' }, now);
  return null;
}
