import { NextResponse } from 'next/server';
import { statementLedger, exactAmount } from '@/lib/statement-ledger';
import { isStrictIsoDate, todayIsoDate } from '@/lib/report-dates';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);

    const asOf = new URL(request.url).searchParams.get('asOf') ?? todayIsoDate();
    if (!isStrictIsoDate(asOf)) return NextResponse.json({ error: 'تاريخ غير صالح' }, { status: 400 });
    const { rows, accounts } = await statementLedger(agencyId, asOf);
    const section = (type: 'asset' | 'liability' | 'equity') => rows.filter(r => r.type === type)
      .map(r => ({ code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, debit: r.totalDebit,
        credit: r.totalCredit, balance: r.balance, synthetic: false }));
    const assets = section('asset'), liabilities = section('liability'), equity = section('equity');
    // Closed profit has already moved to retained earnings. Only open P&L
    // balances belong in the synthetic line.
    const netProfit = exactAmount(rows.reduce((sum, r) => sum +
      (r.type === 'revenue' ? r.balance : r.type === 'expense' ? -r.balance : 0), 0));
    if (netProfit !== 0) equity.push({
      code: '3900', nameAr: 'صافي الربح / الخسارة', nameEn: 'Net Profit / Loss', synthetic: true,
      debit: Math.max(0, -netProfit), credit: Math.max(0, netProfit), balance: netProfit,
    });
    const sum = (lines: typeof assets) => exactAmount(lines.reduce((s, l) => s + l.balance, 0));
    const totalAssets = sum(assets), totalLiabilities = sum(liabilities), totalEquity = sum(equity);
    const totalLiabilitiesAndEquity = exactAmount(totalLiabilities + totalEquity);
    return NextResponse.json({
      asOf, accounts, assets, totalAssets, liabilities, totalLiabilities, equity, totalEquity, netProfit,
      totalLiabilitiesAndEquity, balanced: totalAssets === totalLiabilitiesAndEquity,
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'balance_sheet_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
