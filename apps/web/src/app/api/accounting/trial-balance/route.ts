import { NextResponse } from 'next/server';
import { statementLedger, exactAmount } from '@/lib/statement-ledger';
import { validateReportRange, todayIsoDate } from '@/lib/report-dates';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const params = new URL(request.url).searchParams;
    const asOf = params.get('asOf') ?? todayIsoDate();
    const from = params.get('from');
    const valid = validateReportRange(from ?? asOf, asOf);
    if (!valid.valid) return NextResponse.json({ error: valid.error }, { status: 400 });
    const { rows, accounts } = await statementLedger(agencyId, asOf, from);
    const grandTotalDebit = exactAmount(rows.reduce((s, r) => s + r.totalDebit, 0));
    const grandTotalCredit = exactAmount(rows.reduce((s, r) => s + r.totalCredit, 0));
    const grandPeriodDebit = exactAmount(rows.reduce((s, r) => s + r.periodDebit, 0));
    const grandPeriodCredit = exactAmount(rows.reduce((s, r) => s + r.periodCredit, 0));
    return NextResponse.json({
      asOf, from, rows, accounts, grandTotalDebit, grandTotalCredit, grandPeriodDebit, grandPeriodCredit,
      isBalanced: grandTotalDebit === grandTotalCredit,
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'trial_balance_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
