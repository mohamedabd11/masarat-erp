import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform-admin-auth';
import { tenantIsolationAudit } from '@/lib/tenant-isolation-audit';

export const maxDuration = 60;

// Rollout is separate from build/boot so the old runtime is never broken while
// it still serves the approved alias. No arbitrary SQL or credential output.
export async function GET(request: Request) {
  try {
    await requirePlatformAdmin(request);
    return NextResponse.json(await tenantIsolationAudit(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    await requirePlatformAdmin(request);
    const body = await request.json();
    if (process.env.VERCEL_ENV !== 'preview' ||
        process.env.VERCEL_PROJECT_ID !== 'prj_bo2oCPYyCVU3TrXe7CB1SZtMBJrW' ||
        process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID !== 'masarat-staging' ||
        !process.env.NEXT_PUBLIC_MASARAT_BUILD_ID?.startsWith('readiness-') ||
        body.expectedBuild !== process.env.NEXT_PUBLIC_MASARAT_BUILD_ID ||
        body.action !== 'activate-strict-tenant-rls-v1') {
      return NextResponse.json({ error: 'Activation target or build does not match' }, { status: 409 });
    }
    return NextResponse.json(await tenantIsolationAudit(true), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return failure(error); }
}
function failure(error: unknown) {
  const denied = ['NO_TOKEN','FORBIDDEN'].includes((error as Error)?.message);
  if (!denied) console.error(JSON.stringify({ event: 'tenant_isolation_check_failed', errorType: (error as Error)?.name }));
  return NextResponse.json({ error: denied ? 'ممنوع الوصول' : 'تعذر التحقق من عزل البيانات' }, { status: denied ? 403 : 503 });
}
