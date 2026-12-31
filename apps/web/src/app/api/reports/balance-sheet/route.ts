import { NextResponse } from 'next/server';
import { statementLedger } from '@/lib/statement-ledger';
import { balanceSheetFromLedger } from '@/lib/balance-sheet-statement';
import { isStrictIsoDate, todayIsoDate } from '@/lib/report-dates';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);

    const asOf = new URL(request.url).searchParams.get('asOf') ?? todayIsoDate();
    if (!isStrictIsoDate(asOf)) return NextResponse.json({ error: 'تاريخ غير صالح' }, { status: 400 });
    const ledger = await statementLedger(agencyId, asOf);
    return NextResponse.json(balanceSheetFromLedger(ledger, asOf));
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'balance_sheet_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
