'use client';

import { useState, useEffect, useCallback } from 'react';
import { ACTION_AR, RESOURCE_AR, presentAuditDetails, auditEntryCountLabel } from '@/lib/audit-presentation';
import { apiFetch, ApiError } from '@/lib/api-client';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';
import { Search, RefreshCw, ChevronDown, ChevronUp } from 'lucide-react';

// ─── Types ────────────────────────────────────────────────────────────────────

interface AuditEntry {
  id: string;
  agencyId: string;
  userId: string;
  userEmail: string | null;
  actorNameAr: string | null;
  actorNameEn: string | null;
  action: string;
  resource: string;
  documentNumber: string | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  createdAt: string;
}

// ─── Action badge colour map ──────────────────────────────────────────────────

const ACTION_COLORS: Record<string, string> = {
  create:  'bg-emerald-100 text-emerald-700',
  update:  'bg-blue-100 text-blue-700',
  delete:  'bg-red-100 text-red-700',
  approve: 'bg-violet-100 text-violet-700',
  reject:  'bg-orange-100 text-orange-700',
  reverse: 'bg-amber-100 text-amber-700',
  export:  'bg-slate-100 text-slate-700',
};

// ─── Row component ────────────────────────────────────────────────────────────

function AuditRow({ entry, isAr }: { entry: AuditEntry; isAr: boolean }) {
  const [expanded, setExpanded] = useState(false);

  const actionLabel = isAr ? (ACTION_AR[entry.action] ?? 'عملية مسجلة') : entry.action.replaceAll('_', ' ');
  const resourceLabel = isAr ? (RESOURCE_AR[entry.resource] ?? 'عملية أخرى') : entry.resource.replaceAll('_', ' ');
  const actionColor = ACTION_COLORS[entry.action] ?? 'bg-slate-100 text-slate-700';

  const date = new Date(entry.createdAt);
  const displayLocale = isAr ? 'ar-SA' : 'en-SA';
  const dateStr = date.toLocaleDateString(displayLocale, { calendar: 'gregory', timeZone: 'Asia/Riyadh', year: 'numeric', month: 'short', day: 'numeric' });
  const timeStr = date.toLocaleTimeString(displayLocale, { timeZone: 'Asia/Riyadh', hour: '2-digit', minute: '2-digit' });

  const before = presentAuditDetails(entry.before, isAr);
  const after = presentAuditDetails(entry.after, isAr);
  const hasDetails = before.length > 0 || after.length > 0;

  return (
    <div className="border border-slate-100 rounded-lg overflow-hidden">
      <button type="button"
        disabled={!hasDetails}
        aria-expanded={hasDetails ? expanded : undefined}
        className="flex w-full flex-wrap items-center gap-3 px-4 py-3 bg-white hover:bg-slate-50 cursor-pointer"
        onClick={() => hasDetails && setExpanded(v => !v)}
      >
        {/* Action badge */}
        <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ${actionColor} min-w-[52px] justify-center`}>
          {actionLabel}
        </span>

        {/* Resource */}
        <span className="text-sm font-medium text-slate-800 min-w-[100px]">
          {resourceLabel}
        </span>

        {entry.documentNumber && <bdi className="text-xs font-medium text-brand-700">{entry.documentNumber}</bdi>}

        {/* User */}
        <span className="text-xs text-slate-500 truncate flex-1">
          {(isAr ? entry.actorNameAr || entry.actorNameEn : entry.actorNameEn || entry.actorNameAr)
            || entry.userEmail || (isAr ? 'مستخدم سابق أو النظام' : 'Former user or system')}
        </span>

        {/* Date/Time */}
        <span className="text-xs text-slate-400 whitespace-nowrap">
          {dateStr} {timeStr}
        </span>

        {/* Expand toggle */}
        {hasDetails && (
          <span className="text-slate-400 flex-shrink-0">
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </span>
        )}
      </button>

      {/* Expanded detail panel */}
      {expanded && hasDetails && (
        <div className="border-t border-slate-100 bg-slate-50 px-4 py-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {[{ details: before, label: isAr ? 'قبل' : 'Before' }, { details: after, label: isAr ? 'بعد' : 'After' }].map(({ details, label }) => {
            if (!details.length) return null;
            return <div key={label}>
              <p className="text-xs font-semibold text-slate-600 mb-1">{label}</p>
              <dl className="space-y-1 rounded border border-slate-200 bg-white p-2 text-xs">
                {details.map(field => <div key={field.label} className="grid grid-cols-2 gap-2">
                  <dt className="text-slate-500">{field.label}</dt><dd className="break-words">{field.value}</dd>
                </div>)}
              </dl>
            </div>;
          })}
        </div>
      )}
    </div>
  );
}

// ─── Main client component ────────────────────────────────────────────────────

export function AuditLogClient({ locale }: { locale: string }) {
  const isAr = locale === 'ar';

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // filters
  const [resource, setResource] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: '50', page: String(page) });
      if (resource) params.set('resource', resource);
      if (from)     params.set('from', from);
      if (to)       params.set('to', to);
      if (query.trim()) params.set('q', query.trim());

      const data = await apiFetch<{ auditLog: AuditEntry[]; pagination: { total: number; totalPages: number } }>(`/api/audit-log?${params}`, { signal });
      if (signal?.aborted) return;
      setEntries(data.auditLog ?? []);
      setPages(Math.max(1, data.pagination.totalPages));
      setTotal(data.pagination.total);
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof ApiError && error.status === 403 ? (isAr ? error.message : "You do not have permission to view the audit log.") : isAr ? 'تعذّر تحميل السجل. راجع نطاق التواريخ أو أعد المحاولة.' : 'Unable to load the audit log. Check the date range or retry.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [resource, from, to, query, page, isAr]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <div className="space-y-4">
      {/* Filters */}
      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Input label={isAr ? 'بحث بالعملية أو المستخدم أو رقم المستند' : 'Search by action, user, or document number'} value={query} maxLength={100}
            onChange={event => { setPage(1); setQuery(event.target.value); }} />
          <div className="flex-1 min-w-[160px]">
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isAr ? 'نوع السجل' : 'Resource'}
            </label>
            <select
              value={resource}
              onChange={e => { setPage(1); setResource(e.target.value); }}
              className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-brand-400"
            >
              <option value="">{isAr ? 'الكل' : 'All'}</option>
              {Object.entries(RESOURCE_AR).map(([key, ar]) => (
                <option key={key} value={key}>{isAr ? ar : key}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isAr ? 'من تاريخ' : 'From'}
            </label>
            <Input
              type="date"
              value={from}
              onChange={e => { setPage(1); setFrom(e.target.value); }}
              className="text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isAr ? 'إلى تاريخ' : 'To'}
            </label>
            <Input
              type="date"
              value={to}
              onChange={e => { setPage(1); setTo(e.target.value); }}
              className="text-sm"
            />
          </div>

          <Button onClick={() => void load()} variant="outline" className="gap-2">
            <RefreshCw size={14} />
            {isAr ? 'تحديث' : 'Refresh'}
          </Button>
        </div>
      </Card>

      {/* Results */}
      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          {error}
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<Search size={32} className="text-slate-300" />}
          title={isAr ? 'لا توجد سجلات' : 'No audit entries'}
          description={isAr ? 'لم يتم تسجيل أي عملية بعد أو تغيير فلاتر البحث.' : 'No operations recorded yet, or adjust your filters.'}
        />
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-slate-400">
            {auditEntryCountLabel(total, isAr)}
          </p>
          {entries.map(e => (
            <AuditRow key={e.id} entry={e} isAr={isAr} />
          ))}
        </div>
      )}
      {pages > 1 && <nav className="flex items-center justify-center gap-3" aria-label={isAr ? 'صفحات سجل التدقيق' : 'Audit log pages'}>
        <Button variant="outline" disabled={loading || page <= 1} onClick={() => setPage(page - 1)}>{isAr ? 'السابق' : 'Previous'}</Button>
        <p dir="ltr" className="text-sm text-slate-700">{page} / {pages}</p>
        <Button variant="outline" disabled={loading || page >= pages} onClick={() => setPage(page + 1)}>{isAr ? 'التالي' : 'Next'}</Button>
      </nav>}
    </div>
  );
}
