import { NextResponse } from 'next/server';
import { ApiAuthError } from './api-auth';
import { requireReportAccess } from './report-access';
import { userHasFeature } from './user-permissions';

// This response is only an identity check for the current UI action. It does
// not confer access to any data. Each report still authorizes its own reads.
export async function confirmReportOutput(request: Request, section: 'reports' | 'accounting') {
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    const scope = new URL(request.url).searchParams.get('scope');
    if (section === 'accounting' ? scope !== 'ledger' :
      scope !== 'standard' && scope !== 'manager' && scope !== 'trial') {
      throw new ApiAuthError('طلب غير صالح', 400);
    }
    const { uid, agencyId, role, permissions } = await requireReportAccess(
      request, scope === 'manager' ? 'manager' : 'standard',
    );
    // The trial tab in Reports requires both section grants. The independent
    // accounting route is already checked against accounting by verifyAuth.
    if (scope === 'trial' && !userHasFeature(role, permissions, 'accounting')) {
      throw new ApiAuthError('ليست لديك صلاحية المحاسبة', 403);
    }
    return NextResponse.json({ uid, agencyId, role }, { headers });
  } catch (err) {
    const status = err instanceof ApiAuthError ? err.status : 503;
    return NextResponse.json({ error: 'تعذر اعتماد إخراج التقرير' }, { status, headers });
  }
}
