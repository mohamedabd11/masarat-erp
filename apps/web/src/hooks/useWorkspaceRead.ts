'use client';

import { useCallback, useEffect, useState, type SetStateAction } from 'react';
import { useAuth } from '@masarat/firebase';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { apiFetch, ApiError } from '@/lib/api-client';
import { onDataChange, type Topic } from '@/lib/data-refresh';
import type { FeatureKey } from '@/lib/plan-features';

/** Component-local read state, never a shared cache or an authorization grant.
 * A transient reload must not unmount a form nested beneath its document/list.
 * Confirmed denials/not-found and scope changes discard the previous content.
 */
export function useWorkspaceRead<T>(path: string, feature: FeatureKey, topic?: Topic, revision = 0) {
  const { user } = useAuth();
  const { isLoading, accountStatusUnavailable, canAccess } = useSubscription();
  const scope = JSON.stringify([user?.uid, user?.agencyId, user?.claims?.role, path]);
  const enabled = !!user?.agencyId && !isLoading && !accountStatusUnavailable && canAccess(feature);
  const [state, setState] = useState<{ scope: string; data: T | null; error: unknown; pending: boolean } | null>(null);
  const [version, setVersion] = useState(0);
  const retry = useCallback(() => setVersion(value => value + 1), []);
  useEffect(() => topic ? onDataChange(topic, retry) : undefined, [topic, retry]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setState(previous => ({ scope, data: previous?.scope === scope ? previous.data : null,
      error: previous?.scope === scope ? previous.error : null, pending: true }));
    void apiFetch<T>(path, { signal: controller.signal, cache: 'no-store' }).then(data => {
      if (!controller.signal.aborted) setState({ scope, data, error: null, pending: false });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const discard = error instanceof ApiError && [401, 403, 404].includes(error.status);
      setState(previous => ({ scope, data: !discard && previous?.scope === scope ? previous.data : null, error, pending: false }));
    });
    return () => controller.abort();
  }, [scope, path, enabled, version, revision]);
  const current = state?.scope === scope ? state : null;
  const setData = (update: SetStateAction<T | null>) => setState(previous => {
    if (previous?.scope !== scope) return previous;
    return { ...previous, data: typeof update === 'function' ? (update as (value: T | null) => T | null)(previous.data) : update };
  });
  return { data: current?.data ?? null, error: current?.error, loading: !current || (current.pending && !current.data),
    refreshing: current?.pending ?? false, retry, setData };
}
