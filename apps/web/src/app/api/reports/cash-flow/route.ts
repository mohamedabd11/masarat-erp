import { NextResponse } from 'next/server';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { statementLedger } from '@/lib/statement-ledger';
import { cashFlowFromLedger } from '@/lib/cash-flow-statement';
import { validateReportRange } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const params = new URL(request.url).searchParams;
    const from = params.get('from') ?? '', to = params.get('to') ?? '';
    const valid = validateReportRange(from, to);
    if (!valid.valid) return NextResponse.json({ error: valid.error }, { status: 400 });

    const ledger = await statementLedger(agencyId, to, from, true);
    return NextResponse.json(cashFlowFromLedger(ledger, { from, to }));
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'cash_flow_error', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
