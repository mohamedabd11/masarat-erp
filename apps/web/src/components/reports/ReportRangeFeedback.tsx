'use client';

import { reportRangeIssue, type ReportRangeIssue } from '@/lib/report-dates';

const MESSAGES: Record<ReportRangeIssue, { ar: string; en: string }> = {
  required: { ar: 'أدخل تاريخ البداية وتاريخ النهاية.', en: 'Enter a start date and an end date.' },
  date: { ar: 'أدخل تاريخًا ميلاديًا صحيحًا.', en: 'Enter a valid Gregorian date.' },
  order: { ar: 'يجب أن يكون تاريخ البداية قبل تاريخ النهاية أو مساويًا له.', en: 'The start date must be on or before the end date.' },
};

export function ReportRangeFeedback({ from, to, isAr, optionalFrom = false, unapplied = false }: {
  from: string; to: string; isAr: boolean; optionalFrom?: boolean; unapplied?: boolean;
}) {
  const issue = reportRangeIssue(from, to, optionalFrom);
  if (issue) return <p role="alert" className="w-full text-sm text-red-700">{MESSAGES[issue][isAr ? 'ar' : 'en']}</p>;
  if (unapplied) return <p role="status" className="text-sm text-content-secondary">{isAr ? 'طبّق الفترة لعرض نتائجها.' : 'Apply the selected period to view its results.'}</p>;
  return null;
}
