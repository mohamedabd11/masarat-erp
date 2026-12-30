'use client';

import type { ReactNode } from 'react';
import { REPORT_CATALOG, REPORT_CATEGORY, reportTitle, type ReportId } from '@/lib/report-catalog';
import { cn } from '@/lib/utils';

export function ReportTabs({ items, active, onChange, isAr }: {
  items: { id: ReportId; icon: ReactNode }[]; active: ReportId; onChange: (id: ReportId) => void; isAr: boolean;
}) {
  return <nav aria-label={isAr ? 'التقارير' : 'Reports'} className="space-y-3 print:hidden">
    <label className="grid gap-1 text-sm text-content-secondary sm:hidden">
      {isAr ? 'اختر التقرير' : 'Choose a report'}
      <select value={active} aria-label={isAr ? 'اختر التقرير' : 'Choose a report'} aria-controls="report-panel" className="w-full rounded-lg border border-surface-border bg-surface-card p-2 text-content-primary"
        onChange={event => { const item = items.find(row => row.id === event.target.value); if (item) onChange(item.id); }}>
        {(['statement', 'supporting', 'vat'] as const).map(category => <optgroup key={category} label={REPORT_CATEGORY[category][isAr ? 'ar' : 'en']}>
          {items.filter(item => REPORT_CATALOG[item.id].category === category).map(item => <option key={item.id} value={item.id}>{reportTitle(item.id, isAr)}</option>)}
        </optgroup>)}
      </select>
    </label>
    <div role="tablist" aria-label={isAr ? 'التقارير' : 'Reports'} className="hidden gap-1 overflow-x-auto border-b border-surface-border pb-px sm:flex"
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = items.findIndex(item => item.id === active);
        const direction = (event.key === 'ArrowRight' ? 1 : -1) * (isAr ? -1 : 1);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + direction + items.length) % items.length;
        const item = items[next]; if (!item) return;
        onChange(item.id);
        const button = event.currentTarget.querySelector<HTMLButtonElement>(`#report-tab-${item.id}`);
        button?.focus(); button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }}>
      {items.map(item => <button key={item.id} id={`report-tab-${item.id}`} role="tab" type="button" aria-selected={item.id === active}
        aria-controls="report-panel" tabIndex={item.id === active ? 0 : -1} onClick={() => onChange(item.id)}
        className={cn('inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-t-lg border-b-2 px-4 py-2.5 text-sm font-medium',
          item.id === active ? 'border-brand-600 bg-surface-elevated text-brand-700' : 'border-transparent text-content-secondary hover:bg-surface-elevated')}>
        {item.icon}{reportTitle(item.id, isAr)}
      </button>)}
    </div>
  </nav>;
}
