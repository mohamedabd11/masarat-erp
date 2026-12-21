import { reconcileDeposits } from '@/lib/customer-deposits';
import { NextResponse } from 'next/server';
import { readForAgency } from '@/lib/db-context';
import { getAgingReport } from '@/lib/ar-aging';
import { ApiAuthError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { isStrictIsoDate, todayIsoDate } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);

    const url        = new URL(request.url);
    const asOfParam  = url.searchParams.get('asOf');
    const filterCust = url.searchParams.get('customerId');

    if (asOfParam && !isStrictIsoDate(asOfParam)) {
      return NextResponse.json({ error: 'asOf يجب أن يكون تاريخاً صحيحاً بصيغة YYYY-MM-DD' }, { status: 400 });
    }
    const detailSnapshotDate = todayIsoDate();
    const asOfStr = asOfParam ?? detailSnapshotDate;
    const historicalDetailAvailable = asOfStr === detailSnapshotDate;
    const data = await readForAgency(agencyId, async tx => {
      const report = await getAgingReport(tx, agencyId, asOfStr, filterCust);
      const deposits = historicalDetailAvailable && !filterCust
        ? await reconcileDeposits(tx, agencyId, asOfStr) : null;
      const reconciliation = report.reconciliation && !historicalDetailAvailable
        ? { ...report.reconciliation, difference: null, reconciled: false }
        : report.reconciliation;
      return { ...report, reconciliation, deposits };
    });

    return NextResponse.json({ ...data, asOf: asOfStr, detailSnapshotDate, historicalDetailAvailable });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'aging_report_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
