'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import type { AppNotification } from '@/app/api/notifications/route';
import { onDataChange } from '@/lib/data-refresh';

export type { AppNotification };

export function useNotifications(locale: string) {
  const { user } = useAuth();
  const agencyId = (user?.agencyId as string | undefined) ?? null;
  const scope = user ? `${agencyId}:${user.uid}:${user.claims?.role ?? ''}:${locale}` : '';
  const [loaded, setLoaded] = useState<{ scope: string; items: AppNotification[] } | null>(null);
  const notifications = loaded?.scope === scope ? loaded.items : [];
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    const unsubscribe = ['finance', 'hr', 'settings'].map(topic => onDataChange(topic as 'finance' | 'hr' | 'settings', refresh));
    return () => unsubscribe.forEach(stop => stop());
  }, []);

  useEffect(() => {
    if (!agencyId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    apiFetch<{ notifications: AppNotification[] }>(`/api/notifications?locale=${locale}`)
      .then(d => { if (!cancelled) setLoaded({ scope, items: d.notifications }); })
      .catch(() => { if (!cancelled) setLoaded({ scope, items: [] }); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [agencyId, scope, locale, revision]);

  return { notifications, loading, count: notifications.length };
}
