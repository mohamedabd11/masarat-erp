'use client';

import { useEffect, useRef } from 'react';
import { getAuth } from 'firebase/auth';
import { getApp } from '@masarat/firebase';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { apiFetch } from '@/lib/api-client';
import { downloadCSV as saveCSV } from '@/lib/csv-download';
import { REPORT_DENIED, type OutputScope } from '@/lib/report-session';

interface VerifiedSubject { uid: string; agencyId: string; role: string }

export function useReportOutput(scope: OutputScope, isAr: boolean, view: string = scope, enabled = true) {
  const { reportSubject } = useSubscription();
  const active = useRef<AbortController | null>(null);
  const currentView = useRef('');
  const key = JSON.stringify([scope, view, reportSubject, enabled]);
  currentView.current = key;

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const deny = (event: Event) => {
      const denied = (event as CustomEvent<string>).detail;
      if (denied === 'session' || denied === scope ||
          (denied === 'standard' && scope !== 'ledger') ||
          (denied === 'ledger' && scope === 'trial')) controller.abort();
    };
    window.addEventListener(REPORT_DENIED, deny);
    return () => {
      controller.abort();
      window.removeEventListener(REPORT_DENIED, deny);
    };
  }, [reportSubject, scope, view, enabled]);

  // Bind both the data request and the final authorization to this view.
  // Even a response delivered after cancellation must not start a download.
  async function run(prepare: (signal: AbortSignal) => Promise<() => void>) {
    const signal = active.current?.signal;
    if (!enabled || !signal || signal.aborted || !reportSubject) return;
    const isCurrent = () => !signal.aborted && currentView.current === key;
    try {
      const auth = getAuth(getApp());
      const original = auth.currentUser;
      if (!original) {
        window.dispatchEvent(new CustomEvent(REPORT_DENIED, { detail: 'session' }));
        return;
      }
      const commit = await prepare(signal);
      if (!isCurrent() || auth.currentUser !== original) return;
      const path = scope === 'ledger' ? '/api/accounting/trial-balance/access' : '/api/reports/access';
      const subject = await apiFetch<VerifiedSubject>(path + '?scope=' + scope, { signal, cache: 'no-store' });
      if (!isCurrent() || auth.currentUser !== original) return;
      if (subject.uid !== original.uid ||
          JSON.stringify([subject.uid, subject.agencyId, subject.role]) !== reportSubject) {
        window.dispatchEvent(new CustomEvent(REPORT_DENIED, { detail: 'session' }));
        return;
      }
      commit();
    } catch {
      if (isCurrent()) alert(isAr ? 'تعذّر التحقق من صلاحية التقرير. أعد المحاولة.' : 'Could not verify report access. Please retry.');
    }
  }

  return {
    run,
    downloadCSV: (...args: Parameters<typeof saveCSV>) => void run(async () => () => saveCSV(...args)),
    printReport: () => void run(async () => () => window.print()),
  };
}
