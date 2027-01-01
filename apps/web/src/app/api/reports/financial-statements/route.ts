import { NextResponse } from 'next/server';
import { handleApiError, BusinessError } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { financialStatementDraft } from '@/lib/financial-statement-draft';
import { requireReportAccess } from '@/lib/report-access';
import { previousReportYear, validateReportRange } from '@/lib/report-dates';

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const params = new URL(request.url).searchParams;
    const from = params.get('from') ?? '', to = params.get('to') ?? '';
    const range = validateReportRange(from, to);
    if (!range.valid) throw new BusinessError(range.error, 400);
    const compareFrom = params.get('compareFrom') ?? previousReportYear(from);
    const compareTo = params.get('compareTo') ?? previousReportYear(to);
    const comparison = validateReportRange(compareFrom, compareTo);
    if (!comparison.valid) throw new BusinessError(comparison.error, 400);
    if (compareTo >= from) throw new BusinessError('يجب أن تنتهي فترة المقارنة قبل بداية الفترة الحالية', 400);

    const draft = await readForAgency(agencyId, tx => financialStatementDraft(tx, agencyId,
      { from, to }, { from: compareFrom, to: compareTo }));
    return NextResponse.json(draft, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return handleApiError(error, 'financial_statement_draft_failed');
  }
}
