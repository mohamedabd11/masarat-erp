'use client';

import { useEffect, useRef } from 'react';
import { getAuth } from 'firebase/auth';
import { getApp } from '@masarat/firebase';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { apiFetch } from '@/lib/api-client';
import { downloadCSV as saveCSV } from '@/lib/csv-download';
import { formatDate } from '@/lib/utils';
import { printDocument } from '@/lib/isolated-print';
import { REPORT_DENIED, type OutputScope } from '@/lib/report-session';

interface VerifiedSubject { uid: string; agencyId: string; role: string }

export function useReportOutput(scope: OutputScope, isAr: boolean, view: string = scope, enabled = true) {
  const { reportSubject, agencyName } = useSubscription();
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
  async function run(prepare: (signal: AbortSignal) => Promise<() => void | Promise<void>>) {
    const signal = active.current?.signal;
    if (!enabled || !signal || signal.aborted || !reportSubject) return;
    const locationAtStart = window.location.href;
    const isCurrent = () => !signal.aborted && currentView.current === key && window.location.href === locationAtStart;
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
      await commit();
    } catch {
      if (isCurrent()) alert(isAr ? 'تعذّر التحقق من صلاحية التقرير. أعد المحاولة.' : 'Could not verify report access. Please retry.');
    }
  }

  return {
    run,
    downloadCSV: (...args: Parameters<typeof saveCSV>) => void run(async () => () => saveCSV(...args)),
    printReport: (options?: { includeAppendix?: boolean; landscape?: boolean } | React.MouseEvent) => void run(async signal => {
      const source = document.querySelector<HTMLElement>('[data-report-output] [role="tabpanel"], [data-trial-output]');
      if (!source) throw Error('Report document unavailable');
      const periods = [...source.querySelectorAll<HTMLInputElement>('input[type="date"]')].filter(input => input.value)
        .map(input => `${input.getAttribute('aria-label') || input.closest('label')?.textContent?.trim() || (isAr ? 'الفترة' : 'Period')}: ${formatDate(input.value, isAr ? 'ar-SA' : 'en-SA')}`);
      const content = source.cloneNode(true) as HTMLElement;
      return () => printDocument(content, { title: source.getAttribute('aria-label') || (isAr ? 'ميزان المراجعة' : 'Trial Balance'),
        agencyName, subtitle: [...periods, isAr ? 'العملة: ريال سعودي (SAR)' : 'Currency: Saudi riyal (SAR)'].join(' · '), locale: isAr ? 'ar' : 'en', includeAppendix: options && 'includeAppendix' in options ? options.includeAppendix : false, landscape: options && 'landscape' in options ? options.landscape : false, signal });
    }),
  };
}
