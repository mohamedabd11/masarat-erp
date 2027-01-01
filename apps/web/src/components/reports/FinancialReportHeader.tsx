'use client';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { reportAgencyName, reportHeading, type ReportHeadingPeriod } from '@/lib/report-heading';
import type { ReportId } from '@/lib/report-catalog';

/** Same text model supplies the screen and the repeating report print header. */
export function FinancialReportHeader({ id, isAr, period, currencies, details = [] }: { id: ReportId; isAr: boolean; period?: ReportHeadingPeriod; currencies?: string[]; details?: string[] }) {
  const { reportSubject, reportAgencyNames } = useSubscription();
  const agencyName = reportAgencyName(reportAgencyNames, isAr);
  if (!reportSubject) return null;
  const heading = reportHeading(id, isAr, period, currencies);
  heading.lines.push(...details);
  return <header data-financial-report-header data-print-redundant data-report-title={heading.title} data-report-agency={agencyName} data-report-lines={JSON.stringify(heading.lines)} className="space-y-1 text-center text-content-primary [overflow-wrap:anywhere]">
    {agencyName && <p className="text-base font-semibold">{agencyName}</p>}
    <h2 className="text-xl font-bold sm:text-2xl">{heading.title}</h2>
    {heading.lines.map(line => <p key={line} className="text-sm text-content-secondary"><bdi>{line}</bdi></p>)}
  </header>;
}
