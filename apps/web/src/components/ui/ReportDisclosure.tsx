import type { ReactNode } from 'react';

/** Explanations stay available by touch and keyboard; material warnings stay outside. */
export function MetricInfo({ isAr, children, label }: { isAr: boolean; children: ReactNode; label?: string }) {
  return <details data-document-controls className="my-2 text-xs text-content-secondary print:hidden">
    <summary className="w-fit cursor-pointer rounded px-1 py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
      <span aria-hidden="true">ⓘ </span>{label || (isAr ? 'طريقة الاحتساب' : 'Calculation method')}
    </summary><div className="mt-2 max-w-3xl space-y-2 leading-relaxed">{children}</div>
  </details>;
}

/** Never collapse a discrepancy, missing snapshot, or incomplete-data warning. */
export function ReconciliationDetails({ isAr, summary, warning = false, children }: {
  isAr: boolean; summary: ReactNode; warning?: boolean; children: ReactNode;
}) {
  return <section className="space-y-2 rounded-xl border border-surface-border bg-surface-card p-3 text-sm text-content-primary">
    <p role={warning ? 'alert' : 'status'} className={warning ? 'font-semibold text-amber-800 dark:text-amber-300' : 'font-medium'}>{summary}</p>
    <details data-print-appendix className="text-xs text-content-secondary">
      <summary className="w-fit cursor-pointer rounded py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">{isAr ? 'تفاصيل المطابقة' : 'Reconciliation details'}</summary>
      <div className="mt-2 space-y-2">{children}</div>
    </details>
  </section>;
}
