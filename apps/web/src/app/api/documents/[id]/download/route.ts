import { get } from '@vercel/blob';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { documents } from '@/lib/schema';
import { verifyAuth, BusinessError, handleApiError } from '@/lib/api-auth';
import { assertDocumentAccess, documentBlobAccess } from '@/lib/document-access';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    const [doc] = await db.select().from(documents).where(and(eq(documents.id, params.id), eq(documents.agencyId, agencyId)));
    if (!doc) throw new BusinessError('المستند غير موجود', 404);
    await assertDocumentAccess(db, agencyId, role, permissions, doc.entityType, doc.entityId);
    const file = await get(doc.fileUrl, { access: documentBlobAccess(doc.fileUrl, agencyId) });
    if (!file || file.statusCode !== 200) throw new BusinessError('ملف المستند غير موجود', 404);
    const filename = encodeURIComponent(doc.fileName).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
    return new Response(file.stream, { headers: {
      'Content-Type': doc.mimeType || 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) { return handleApiError(error, 'document_download_failed'); }
}
