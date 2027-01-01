'use client';

import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { effectiveSubscriptionStatus } from '@/lib/subscription-state';
import { REPORT_DENIED } from '@/lib/report-session';
import { scheduleAccountRefresh } from '@/lib/account-refresh';
import { ApiError } from '@/lib/api-client';
import { roleCanWrite } from '@/lib/role-write-access';
import { useAuth } from '@masarat/firebase';
import type { FeatureKey } from '@/lib/plan-features';
import { agencyModuleAllowsFeature, userHasFeature, parsePermissions, parseEnabledModules, moduleEnabled as moduleEnabledFn } from '@/lib/user-permissions';

// ─── Types ────────────────────────────────────────────────────────────────────

export type SubscriptionStatus =
  | 'trial'
  | 'active'
  | 'lifetime'
  | 'suspended'
  | 'expired'
  | 'past_due'      // legacy alias → treated as expired
  | 'cancelled'     // legacy alias → treated as expired
  | 'loading';

interface FeatureOverride { featureKey: string; overrideType: string; }
type AgencyNames = { nameAr?: string | null; nameEn?: string | null };

interface SubscriptionContextValue {
  status:        SubscriptionStatus;
  plan:          string;
  agencyName:    string;
  reportAgencyNames: AgencyNames | null;
  maxUsers:      number;
  subscriptionEndDate: string | null;
  isSuperAdmin: boolean;
  canWrite: (feature: FeatureKey) => boolean;
  daysRemaining: number | null;
  isExpired:     boolean;
  isLifetime:    boolean;
  isLoading:     boolean;
  accountStatusUnavailable: boolean;
  preserveDrafts: boolean;
  financialReportsAvailable: boolean;
  reportSubject: string | null;
  managerReportsAvailable: boolean;
  trialAvailable: boolean;
  ledgerAvailable: boolean;
  hasSectionPermission: (feature: FeatureKey) => boolean;
  canAccess:     (feature: FeatureKey) => boolean;
  moduleEnabled: (moduleId: string) => boolean;
}

const SubscriptionContext = createContext<SubscriptionContextValue>({
  status:        'loading',
  plan:          '',
  agencyName:    '',
  reportAgencyNames: null,
  maxUsers:      5,
  subscriptionEndDate: null,
  isSuperAdmin: false,
  canWrite: () => false,
  daysRemaining: null,
  isExpired:     false,
  isLifetime:    false,
  isLoading:     true,
  accountStatusUnavailable: false,
  preserveDrafts: false,
  financialReportsAvailable: false,
  reportSubject: null,
  managerReportsAvailable: false,
  trialAvailable: false,
  ledgerAvailable: false,
  hasSectionPermission: () => false,
  canAccess:     () => false,
  moduleEnabled: () => false,
});

export function useSubscription() {
  return useContext(SubscriptionContext);
}

// ─── Blocked statuses ─────────────────────────────────────────────────────────

const BLOCKED = new Set<SubscriptionStatus>(['expired', 'suspended', 'past_due', 'cancelled']);

// ─── Provider ─────────────────────────────────────────────────────────────────

const SUPER_ADMIN_EMAIL = process.env['NEXT_PUBLIC_SUPER_ADMIN_EMAIL'] ?? '';

export function SubscriptionProvider({ children }: { children: ReactNode }) {
  const { user, loading: authLoading } = useAuth();
  const [status,        setStatus]        = useState<SubscriptionStatus>('loading');
  const [plan,          setPlan]          = useState('');
  const [agencyName,    setAgencyName]    = useState('');
  const [reportAgencyNames, setReportAgencyNames] = useState<AgencyNames | null>(null);
  const [subscriptionEndDate, setSubscriptionEndDate] = useState<string | null>(null);
  const [maxUsers,      setMaxUsers]      = useState(5);
  const [daysRemaining, setDaysRemaining] = useState<number | null>(null);
  const [isLoading,     setIsLoading]     = useState(true);
  const [accountStatusUnavailable, setAccountStatusUnavailable] = useState(false);
  const [preserveDrafts, setPreserveDrafts] = useState(false);
  const [revokedSet,    setRevokedSet]    = useState<Set<string>>(new Set());
  const [userRole,      setUserRole]      = useState<string>('');
  const [userPerms,     setUserPerms]     = useState<FeatureKey[] | null>(null);
  const [enabledModules, setEnabledModules] = useState<string[] | null>(null);

  const isSuperAdmin = !!SUPER_ADMIN_EMAIL && user?.email === SUPER_ADMIN_EMAIL;
  const [reportIdentity, setReportIdentity] = useState<string | null>(null);
  const identity = user ? JSON.stringify([user.uid, user.agencyId, user.claims?.role]) : null;

  const [denied, setDenied] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const deny = (event: Event) => {
      const scope = (event as CustomEvent<string>).detail;
      setDenied(previous => new Set(previous).add(scope));
    };
    window.addEventListener(REPORT_DENIED, deny);
    return () => window.removeEventListener(REPORT_DENIED, deny);
  }, []);

  const load = useCallback(async (subject: string, signal: AbortSignal, showLoading: boolean) => {
    if (showLoading) {
      setReportIdentity(null);
      setIsLoading(true);
    }
    let authorizationRejected = false;
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) throw new TypeError('Offline');
      const { apiFetch } = await import('@/lib/api-client');

      const options = { signal, cache: 'no-store' as const };
      const settingsData = await apiFetch<{
          agency: {
            subscriptionStatus: string;
            plan: string;
            nameAr: string;
            nameEn?: string;
            trialEndDate?: string;
            subscriptionEndDate?: string;
            maxUsers?: number;
            enabledModules?: string | null;
          };
          overrides?: FeatureOverride[];
          user?: { role?: string; permissions?: string | null } | null;
        }>('/api/settings?view=context', options).catch(error => {
          if (error instanceof ApiError && error.status === 403) { authorizationRejected = true; return null; }
          throw error;
        });

      if (signal.aborted) return;
      if (settingsData) {
        const { agency } = settingsData;
        const featuresData = Array.isArray(settingsData.overrides) ? { overrides: settingsData.overrides }
          : await apiFetch<{ overrides: FeatureOverride[] }>('/api/agencies/my-features', options);
        if (signal.aborted) return;
        setAgencyName(agency.nameAr ?? agency.nameEn ?? '');
        setReportAgencyNames({ nameAr: agency.nameAr, nameEn: agency.nameEn });
        setPlan(agency.plan ?? '');
        setMaxUsers(agency.maxUsers ?? 5);
        setSubscriptionEndDate(agency.subscriptionStatus === 'trial' ? agency.trialEndDate ?? null : agency.subscriptionEndDate ?? null);

        // Compute trial days remaining
        const trialDaysLeft = agency.trialEndDate
          ? Math.ceil((new Date(agency.trialEndDate).getTime() - Date.now()) / 86_400_000)
          : null;

        setStatus(effectiveSubscriptionStatus(agency) as SubscriptionStatus);
        setDaysRemaining(trialDaysLeft !== null ? Math.max(0, trialDaysLeft) : null);

        setEnabledModules(parseEnabledModules(agency.enabledModules ?? null));
        const me = settingsData.user;
        setUserRole(me?.role ?? '');
        setUserPerms(parsePermissions(me?.permissions ?? null));
        setRevokedSet(new Set(featuresData.overrides.filter(o => o.overrideType === 'revoke').map(o => o.featureKey)));
        setReportIdentity(typeof me?.role === 'string' ? subject : null);
        setAccountStatusUnavailable(false);
        setPreserveDrafts(false);
      } else {
        // Keep the subscription fallback separate from access: without a
        // matching identity context, all private sections remain unavailable.
        setPreserveDrafts(false);
        setReportIdentity(null);
        const metadata = await apiFetch<{ agency: { subscriptionStatus: string; plan: string; nameAr: string; nameEn?: string } }>('/api/auth/account-status', options);
        if (signal.aborted) return;
        setStatus(metadata.agency.subscriptionStatus as SubscriptionStatus);
        setAgencyName(metadata.agency.nameAr || metadata.agency.nameEn || '');
        setPlan(metadata.agency.plan);
        setRevokedSet(new Set());
        setEnabledModules([]);
        setDaysRemaining(null);
        setAccountStatusUnavailable(!BLOCKED.has(metadata.agency.subscriptionStatus as SubscriptionStatus));
      }
      return true;
    } catch (error) {
      if (!signal.aborted) {
        setReportIdentity(null);
        // Retain only in-memory UI state during transport/server failures. A
        // confirmed authorization rejection must destroy the previous draft.
        setPreserveDrafts(!authorizationRejected && (!(error instanceof ApiError) || error.status >= 500));
        setAccountStatusUnavailable(true);
      }
      return false;
    } finally {
      if (!signal.aborted) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    setDenied(new Set());
    setReportIdentity(null);
    setSubscriptionEndDate(null);
    setPreserveDrafts(false);
    if (authLoading) return;
    if (isSuperAdmin) {
      setStatus('active'); setPlan('super_admin'); setIsLoading(false);
      return;
    }
    const agencyId = user?.agencyId as string | undefined;
    if (!agencyId || !identity) { setIsLoading(false); return; }
    const stop = scheduleAccountRefresh((signal, initial) => load(identity, signal, initial));
    return stop;
  }, [user?.agencyId, identity, isSuperAdmin, authLoading, load]);

  const isLifetime = status === 'lifetime';
  const isExpired  = !isSuperAdmin && !isLifetime && BLOCKED.has(status);

  const reportRole = user?.claims?.role ?? '';
  const financialReportsAvailable = !denied.has('session') && !authLoading && !isLoading && !isExpired && !!user?.agencyId &&
    (isSuperAdmin || agencyModuleAllowsFeature(enabledModules, 'reports')) &&
    (isSuperAdmin || (identity !== null && reportIdentity === identity)) &&
    ['owner', 'admin', 'manager', 'accountant'].includes(reportRole) &&
    !revokedSet.has('reports') && !revokedSet.has('financial_reports');

  function hasSectionPermission(feature: FeatureKey): boolean {
    if (!user || authLoading || isLoading || (!isSuperAdmin && reportIdentity !== identity)) return false;
    return isSuperAdmin || userHasFeature(userRole, userPerms, feature);
  }

  function canAccess(feature: FeatureKey): boolean {
    // Never apply a previous account's role/modules while this identity loads.
    if (!user || authLoading || isLoading || (!isSuperAdmin && reportIdentity !== identity)) return false;
    if (feature === 'reports') {
      return financialReportsAvailable && !denied.has('standard') && (isSuperAdmin || userHasFeature(reportRole, userPerms, feature));
    }
    if (isSuperAdmin) return true;
    if (isExpired) return false;
    if (!agencyModuleAllowsFeature(enabledModules, feature)) return false;
    // Admin-disabled feature for this agency
    if (revokedSet.has(feature)) return false;
    // Section-level permission for this specific user
    if (!userHasFeature(userRole, userPerms, feature)) return false;
    return true;
  }

  function moduleEnabled(moduleId: string): boolean {
    if (!user || authLoading || isLoading || (!isSuperAdmin && reportIdentity !== identity)) return false;
    if (isSuperAdmin) return true;
    return moduleEnabledFn(enabledModules, moduleId);
  }

  return (
    <SubscriptionContext.Provider value={{
      status, plan, agencyName, maxUsers, daysRemaining, subscriptionEndDate, isSuperAdmin,
      reportAgencyNames: financialReportsAvailable && reportIdentity === identity ? reportAgencyNames : null,
      canWrite: feature => canAccess(feature) && (isSuperAdmin || roleCanWrite(userRole)),
      isExpired, isLifetime, isLoading, accountStatusUnavailable, preserveDrafts, financialReportsAvailable, hasSectionPermission, canAccess, moduleEnabled,
      reportSubject: financialReportsAvailable ? identity : null,
      managerReportsAvailable: !denied.has('manager'),
      trialAvailable: !denied.has('trial') && !denied.has('ledger'),
      ledgerAvailable: !denied.has('ledger'),
    }}>
      {children}
    </SubscriptionContext.Provider>
  );
}
