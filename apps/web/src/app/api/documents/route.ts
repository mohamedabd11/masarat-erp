import { NextResponse } from 'next/server';
import { eq, and, asc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { documents } from '@/lib/schema';
import { verifyAuth, ApiAuthError, BusinessError } from '@/lib/api-auth';
import { assertDocumentAccess, documentStorageReady } from '@/lib/document-access';

export async function GET(req: Request) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(req);
    const { searchParams } = new URL(req.url);
    const entityType = searchParams.get('entityType');
    const entityId   = searchParams.get('entityId');

    if (!entityType || !entityId) {
      return NextResponse.json({ error: 'entityType و entityId مطلوبان' }, { status: 400 });
    }

    await assertDocumentAccess(db, agencyId, role, permissions, entityType, entityId);
    const docs = await db.select()
      .from(documents)
      .where(and(
        eq(documents.agencyId, agencyId),
        eq(documents.entityType, entityType),
        eq(documents.entityId, entityId),
      ))
      .orderBy(asc(documents.createdAt));

    return NextResponse.json({ documents: docs, uploadAvailable: documentStorageReady(), maxUploadBytes: 4 * 1024 * 1024 });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
