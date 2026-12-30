'use client';

import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@masarat/firebase';
import { getAuth } from 'firebase/auth';
import { getApp } from '@masarat/firebase';
import { useSubscription } from '@/providers/SubscriptionProvider';
import type { FeatureKey } from '@/lib/plan-features';
import { printDocument, type PrintDocumentOptions } from '@/lib/isolated-print';

export function useDocumentPrint(features: FeatureKey[], locale: string, resource = '') {
  const { user } = useAuth(); const { canAccess } = useSubscription();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const key = JSON.stringify([user?.uid, user?.agencyId, user?.claims.role, features.map(f => canAccess(f)), locale, resource]);
  const current = useRef(key); current.current = key;
  useEffect(() => { active.current?.abort(); setBusy(false); setError(''); return () => active.current?.abort(); }, [key]);
  async function print(load: (signal: AbortSignal) => Promise<{ element: HTMLElement; options: Omit<PrintDocumentOptions, 'signal' | 'locale'> }>) {
    if (busy || !user || !features.every(feature => canAccess(feature))) return;
    const original = getAuth(getApp()).currentUser;
    if (!original || original.uid !== user.uid) return;
    active.current?.abort(); const controller = new AbortController(); active.current = controller;
    setBusy(true); setError('');
    try {
      const result = await load(controller.signal);
      if (controller.signal.aborted || key !== current.current || getAuth(getApp()).currentUser !== original) return;
      await printDocument(result.element, { ...result.options, locale, signal: controller.signal });
    } catch { if (!controller.signal.aborted) setError(locale === 'ar' ? 'تعذّر تجهيز المستند للطباعة. أعد المحاولة.' : 'Could not prepare the document for printing. Please retry.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return { print, busy, error };
}
