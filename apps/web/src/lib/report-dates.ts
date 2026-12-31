import { dateInTimeZone } from './hr-validation';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isStrictIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  return parsed.getUTCFullYear() === year
    && parsed.getUTCMonth() === month - 1
    && parsed.getUTCDate() === day;
}

export type ReportRangeValidation =
  | { valid: true }
  | { valid: false; error: string };

export type ReportRangeIssue = 'required' | 'date' | 'order';
/** UI classification; keeps existing API validation/error contracts unchanged. */
export function reportRangeIssue(from: string, to: string, optionalFrom = false): ReportRangeIssue | null {
  if (!to || (!optionalFrom && !from)) return 'required';
  if (!isStrictIsoDate(to) || (from && !isStrictIsoDate(from))) return 'date';
  if (from && from > to) return 'order';
  return null;
}

export function validateReportRange(from: string, to: string): ReportRangeValidation {
  if (!isStrictIsoDate(from) || !isStrictIsoDate(to)) {
    return { valid: false, error: 'صيغة التاريخ يجب أن تكون YYYY-MM-DD وتمثل تاريخاً صحيحاً' };
  }
  if (from > to) {
    return { valid: false, error: 'تاريخ البداية يجب ألا يكون بعد تاريخ النهاية' };
  }
  return { valid: true };
}

export function todayIsoDate(now = new Date()): string {
  return dateInTimeZone(now);
}

/** A validated date in the previous year, clamped for February 29. */
export function previousReportYear(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
  return `${String(year - 1).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}
