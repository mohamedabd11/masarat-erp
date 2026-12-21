import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { providerCredentials } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_ADMIN_ONLY } from '@/lib/api-auth';
import { testAmadeusConnection } from '@/lib/providers/amadeus';
import { decryptJson } from '@/lib/crypto';

// POST /api/settings/providers/:id/test
// Tests connectivity to the GDS provider using stored credentials.
// Updates testedAt, testStatus, testError on the credential record.
// Returns latencyMs on success or error message on failure.
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);

    const [row] = await db
      .select({
        id:           providerCredentials.id,
        providerCode: providerCredentials.providerCode,
        credentials:  providerCredentials.credentials,
      })
      .from(providerCredentials)
      .where(and(
        eq(providerCredentials.id, params.id),
        eq(providerCredentials.agencyId, agencyId),
      ));

    if (!row) {
      return NextResponse.json({ error: 'التكوين غير موجود' }, { status: 404 });
    }

    if (!row.credentials) {
      return NextResponse.json({ error: 'بيانات المزود غير متاحة للاختبار' }, { status: 422 });
    }

    const now = new Date();
    let latencyMs: number | null = null;
    let testError: string | null = null;

    try {
      latencyMs = await runConnectionTest(row.providerCode, await decryptJson(row.credentials));
    } catch {
      testError = row.providerCode === 'amadeus'
        ? 'فشل اختبار الاتصال. تحقّق من بيانات المزود والبيئة المحددة.'
        : 'اختبار الاتصال لهذا المزود غير مدعوم بعد';
    }

    const [tested] = await db.transaction(tx => tx.update(providerCredentials)
        .set({
          isActive:   testError === null,
          testedAt:   now,
          testStatus: testError === null ? 'success' : 'failed',
          testError,
          updatedAt:  now,
        })
        .where(and(eq(providerCredentials.id, params.id), eq(providerCredentials.agencyId, agencyId),
          eq(providerCredentials.credentials, row.credentials)))
        .returning({ id: providerCredentials.id }));
    if (!tested) return NextResponse.json({ error: 'تغيّرت بيانات المزود أثناء الاختبار، أعد اختباره' }, { status: 409 });
    if (testError) return NextResponse.json({ success: false, error: testError }, { status: 502 });

    return NextResponse.json({ success: true, latencyMs });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'provider_test_error', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

async function runConnectionTest(providerCode: string, credentials: unknown): Promise<number> {
  switch (providerCode) {
    case 'amadeus':
      return testAmadeusConnection(credentials);
    case 'sabre':
    case 'galileo':
    case 'worldspan':
      throw new Error(`اختبار الاتصال لمزود ${providerCode} غير مدعوم بعد`);
    default:
      throw new Error(`مزود غير معروف: ${providerCode}`);
  }
}
