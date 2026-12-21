import { NextResponse } from 'next/server';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { logAudit } from '@/lib/audit';
import { recognizeAgencyRevenue } from '@/lib/revenue-recognition';

// POST {} explicitly requests all due agency invoices. A malformed selection
// must never widen a targeted action to the entire agency.
function selection(value: unknown): string[] | undefined {
  const invalid = () => new BusinessError('حدد فواتير صالحة أو أرسل كائنًا فارغًا لمعالجة كل المستحق.', 400);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  if (!Object.keys(value).length) return undefined;
  if (Object.keys(value).length !== 1 || !('invoiceIds' in value)) throw invalid();
  const ids = value.invoiceIds;
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim())) throw invalid();
  return Array.from(new Set<string>(ids));
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    if (!agencyId) throw new ApiAuthError('يلزم تحديد الوكالة', 403);
    const ids = selection(await request.json().catch(() => null));
    const recognized = await recognizeAgencyRevenue(agencyId, uid, ids);

    await logAudit({ agencyId, userId: uid, action: 'update', resource: 'invoice_revenue_recognition', resourceId: agencyId, after: { count: recognized.length, invoiceIds: recognized.map((r) => r.id) } });
    return NextResponse.json({ success: true, recognized: recognized.length, invoices: recognized });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'recognize_revenue_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
