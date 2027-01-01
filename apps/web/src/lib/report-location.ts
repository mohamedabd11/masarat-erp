import { reportRangeIssue, isStrictIsoDate } from './report-dates';
import { REPORT_CATALOG, type ReportId } from './report-catalog';
import type { CoaReportDepth } from './coa-hierarchy';

const query = () => typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search);
export function readReportTab(): ReportId {
  const value = query().get('report') || 'overview';
  return Object.prototype.hasOwnProperty.call(REPORT_CATALOG, value) ? value as ReportId : 'overview';
}
export function writeReportQuery(values: Record<string, string | null>, push = false) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) { if (value === null) url.searchParams.delete(key); else url.searchParams.set(key, value); }
  window.history[push ? 'pushState' : 'replaceState'](null, '', url.pathname + url.search + url.hash);
}
export function readReportRange<T extends { from: string; to: string } | null>(prefix: string, fallback: T, optionalFrom = false): T | { from: string; to: string } {
  const params = query(), from = params.get(prefix + 'From') || '', to = params.get(prefix + 'To') || '';
  return reportRangeIssue(from, to, optionalFrom) ? fallback : { from, to };
}
export function writeReportRange(prefix: string, range: { from: string; to: string }, optionalFrom = false) {
  if (!reportRangeIssue(range.from, range.to, optionalFrom)) writeReportQuery({ [prefix + 'From']: range.from || null, [prefix + 'To']: range.to });
}
export function readReportAsOf(prefix: string, fallback: string) { const value = query().get(prefix + 'AsOf') || ''; return isStrictIsoDate(value) ? value : fallback; }
export function readReportDepth(prefix: string): CoaReportDepth { const value = query().get(prefix + 'Depth'); return value === 'all' ? 'all' : value === '4' ? 4 : 3; }
export function readReportYear(prefix: string, fallback: number) { const value = query().get(prefix + 'Year') || ''; return /^\d{4}$/.test(value) && Number(value) >= 1900 && Number(value) <= fallback ? Number(value) : fallback; }
