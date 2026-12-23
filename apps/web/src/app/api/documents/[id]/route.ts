import { NextResponse } from 'next/server';
import { del } from '@vercel/blob';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { documents } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP } from '@/lib/api-auth';
import { assertDocumentAccess, documentStorageReady, documentBlobAccess } from '@/lib/document-access';

type RouteCtx = { params: { id: string } };

export async function DELETE(req: Request, { params }: RouteCtx) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(req);
    assertRole(role, [...ROLES_AGENT_UP]);

    const [doc] = await db.select()
      .from(documents)
      .where(and(eq(documents.id, params.id), eq(documents.agencyId, agencyId)));

    if (!doc) return NextResponse.json({ error: 'المستند غير موجود' }, { status: 404 });

    await assertDocumentAccess(db, agencyId, role, permissions, doc.entityType, doc.entityId);
    documentBlobAccess(doc.fileUrl, agencyId);
    if (!documentStorageReady()) throw new BusinessError('تخزين الملفات غير مهيأ؛ لم يُحذف المستند', 503);
    await del(doc.fileUrl);

    await db.transaction(async (tx) => {
      await tx.delete(documents).where(and(eq(documents.id, params.id), eq(documents.agencyId, agencyId)));
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'document_delete_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
