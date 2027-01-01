'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import type { AppNotification } from '@/app/api/notifications/route';
import { scheduleOptionalRefresh } from '@/lib/optional-refresh';

export type { AppNotification };

export function useNotifications(locale: string, enabled = true) {
  const { user } = useAuth();
  const agencyId = (user?.agencyId as string | undefined) ?? null;
  const scope = user ? `${agencyId}:${user.uid}:${user.claims?.role ?? ''}:${locale}` : '';
  const [loaded, setLoaded] = useState<{ scope: string; items: AppNotification[] } | null>(null);
  const notifications = enabled && loaded?.scope === scope ? loaded.items : [];
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!agencyId || !enabled) { setLoading(false); return; }
    return scheduleOptionalRefresh(async signal => {
      setLoading(true);
      try {
        const data = await apiFetch<{ notifications: AppNotification[] }>(`/api/notifications?locale=${locale}`, { signal });
        if (!signal.aborted) setLoaded({ scope, items: data.notifications });
        return true;
      } catch { if (!signal.aborted) setLoaded({ scope, items: [] }); return false; }
      finally { if (!signal.aborted) setLoading(false); }
    }, ['finance', 'hr', 'settings']);
  }, [agencyId, scope, locale, enabled]);

  return { notifications, loading, count: notifications.length };
}
