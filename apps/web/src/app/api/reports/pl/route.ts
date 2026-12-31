import { eq } from 'drizzle-orm';
import { chartOfAccounts } from '@/lib/schema';
import { readFinancialReview } from '@/lib/financial-review-store';
import { financialIncomePresentation } from '@/lib/financial-income-presentation';
import { NextResponse } from 'next/server';
import { readForAgency } from '@/lib/db-context';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { getProfitAndLoss } from '@/lib/profit-and-loss';
import { validateReportRange } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const url = new URL(request.url);
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    if (!from || !to) {
      return NextResponse.json({ error: 'from و to مطلوبان (YYYY-MM-DD)' }, { status: 400 });
    }
    const validation = validateReportRange(from, to);
    if (!validation.valid) return NextResponse.json({ error: validation.error }, { status: 400 });
    const {result,presentation} = await readForAgency(agencyId, async tx => {
      const result=await getProfitAndLoss(tx,agencyId,{from,to});
      const review=await readFinancialReview(tx,agencyId,{from,to});
      if(!review.revision)return {result,presentation:null};
      const chart=await tx.select({code:chartOfAccounts.code,subType:chartOfAccounts.subType}).from(chartOfAccounts).where(eq(chartOfAccounts.agencyId,agencyId));
      const value=financialIncomePresentation(result,new Map(chart.map(a=>[a.code,review.review.classes[a.code]??a.subType])));
      return {result,presentation:{reviewRevision:review.revision,grossProfit:value.grossProfit,classificationPending:value.classificationPending}};
    });
    return NextResponse.json({
      from, to, revenue: result.revenue, expenses: result.expenses,
      totalRevenue: result.totalRevenue, totalExpenses: result.totalExpenses, netIncome: result.netIncome,
      ...(presentation?{presentation}:{}),
      ...(url.searchParams.get('groupBy') === 'serviceType' ? { byServiceType: result.byServiceType } : {}),
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'pl_report_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
