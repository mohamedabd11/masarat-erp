import type { ReactNode } from 'react';
export function ReportTableRegion({ isAr, label, children }: { isAr: boolean; label: string; children: ReactNode }) {
  return <div className="min-w-0">
    <p className="mb-2 text-xs text-content-secondary print:hidden">{isAr ? 'يمكن تمرير الجدول لعرض جميع الأعمدة.' : 'Scroll the table to view every column.'}</p>
    <div data-report-table-region className="max-w-full overflow-x-auto rounded focus-visible:ring-2 focus-visible:ring-brand-500" role="region" tabIndex={0} aria-label={label}>{children}</div>
  </div>;
}
