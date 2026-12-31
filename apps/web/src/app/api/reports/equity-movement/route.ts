import { NextResponse } from 'next/server';
import { requireReportAccess } from '@/lib/report-access';
import { handleApiError } from '@/lib/api-auth';
import { statementLedger } from '@/lib/statement-ledger';
import { equityMovement } from '@/lib/equity-movement';
import { previousReportYear, todayIsoDate, validateReportRange } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const params = new URL(request.url).searchParams;
    const today = todayIsoDate();
    const from = params.get('from') ?? `${today.slice(0, 4)}-01-01`, to = params.get('to') ?? today;
    const valid = validateReportRange(from, to);
    if (!valid.valid) return NextResponse.json({ error: valid.error }, { status: 400 });
    const compareFrom = params.get('compareFrom') ?? previousReportYear(from), compareTo = params.get('compareTo') ?? previousReportYear(to);
    const comparisonValid = validateReportRange(compareFrom, compareTo);
    if (!comparisonValid.valid) return NextResponse.json({ error: comparisonValid.error }, { status: 400 });
    // Each ledger includes all prior posted activity and the opening COA balances.
    const current = await statementLedger(agencyId, to, from);
    const comparison = await statementLedger(agencyId, compareTo, compareFrom);
    return NextResponse.json({ period: { from, to }, comparisonPeriod: { from: compareFrom, to: compareTo }, currency: 'SAR',
      current: equityMovement(current.rows), comparison: equityMovement(comparison.rows),
      classification: 'ledger-bridge-only', statutoryPackageComplete: false,
    });
  } catch (error) { return handleApiError(error, 'equity_movement_failed'); }
}
