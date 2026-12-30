'use client';

import { useState, type ReactNode } from 'react';
import { REPORT_CATALOG, REPORT_CATEGORY, reportTitle, type ReportId } from '@/lib/report-catalog';

/** One categorized, searchable picker at every width; permission-filtered items only. */
export function ReportTabs({ items, active, onChange, isAr }: {
  items: { id: ReportId; icon: ReactNode }[]; active: ReportId; onChange: (id: ReportId) => void; isAr: boolean;
}) {
  const [query, setQuery] = useState('');
  const matching = items.filter(item => reportTitle(item.id, isAr).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <nav aria-label={isAr ? 'التقارير' : 'Reports'} className="grid gap-3 rounded-xl border border-surface-border bg-surface-card p-3 sm:grid-cols-2 print:hidden">
    <label className="grid gap-1 text-sm text-content-secondary">
      {isAr ? 'البحث عن تقرير' : 'Find a report'}
      <input type="search" value={query} onChange={event => setQuery(event.target.value)} className="w-full rounded-lg border border-surface-border bg-surface-card p-2 text-content-primary" />
    </label>
    <label className="grid gap-1 text-sm text-content-secondary">
      {isAr ? 'اختر التقرير' : 'Choose a report'}
      <select value={active} aria-label={isAr ? 'اختر التقرير' : 'Choose a report'} aria-controls="report-panel" className="w-full min-w-0 rounded-lg border border-surface-border bg-surface-card p-2 text-content-primary"
        onChange={event => { const item = items.find(row => row.id === event.target.value); if (item) { onChange(item.id); setQuery(''); } }}>
        {(['statement', 'supporting', 'vat'] as const).map(category => <optgroup key={category} label={REPORT_CATEGORY[category][isAr ? 'ar' : 'en']}>
          {items.filter(item => REPORT_CATALOG[item.id].category === category && (item.id === active || matching.includes(item))).map(item => <option key={item.id} value={item.id}>{reportTitle(item.id, isAr)}</option>)}
        </optgroup>)}
      </select>
    </label>
    {query && matching.length === 0 && <p role="status" className="text-sm text-content-secondary sm:col-span-2">{isAr ? 'لا توجد تقارير تطابق البحث؛ التقرير الحالي ما زال محددًا.' : 'No matching reports; the current report remains selected.'}</p>}
  </nav>;
}
