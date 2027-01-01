import { NextResponse } from 'next/server';
import { put } from '@vercel/blob';
import { db } from '@/lib/db';
import { documents } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_AGENT_UP } from '@/lib/api-auth';
import { assertDocumentAccess, documentStorageReady } from '@/lib/document-access';

const VALID_ENTITY_TYPES = new Set(['booking', 'group_trip', 'customer', 'supplier']);
const MAX_FILE_SIZE      = 4 * 1024 * 1024; // Below the Vercel Function request limit.

export async function POST(req: Request) {
  try {
    const { uid, agencyId, role, permissions } = await verifyAuth(req);
    assertRole(role, [...ROLES_AGENT_UP]);

    if (!documentStorageReady()) {
      return NextResponse.json({ error: 'تخزين الملفات غير مهيأ' }, { status: 503 });
    }

    const form = await req.formData();
    const file       = form.get('file')       as File   | null;
    const entityType = form.get('entityType') as string | null;
    const entityId   = form.get('entityId')   as string | null;

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: 'الملف مطلوب' }, { status: 400 });
    }
    if (!entityType || !VALID_ENTITY_TYPES.has(entityType)) {
      return NextResponse.json({ error: 'نوع الكيان غير صالح' }, { status: 400 });
    }
    if (!entityId) {
      return NextResponse.json({ error: 'معرّف الكيان مطلوب' }, { status: 400 });
    }
    if (file.size === 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json({ error: 'اختر ملفًا غير فارغ لا يتجاوز 4 ميجابايت' }, { status: 400 });
    }

    await assertDocumentAccess(db, agencyId, role, permissions, entityType, entityId);

    const safeName = file.name.replace(/[^a-zA-Z0-9._\-]/g, '_');
    const blobPath = `${agencyId}/${entityType}/${entityId}/${crypto.randomUUID()}-${safeName}`;

    const blob = await put(blobPath, file, {
      access: 'private',
    });

    const now = new Date();
    const [doc] = await db.transaction(async (tx) => tx.insert(documents).values({
      id:         crypto.randomUUID(),
      agencyId,
      entityType,
      entityId,
      fileName:   file.name,
      fileUrl:    blob.url,
      fileSize:   file.size,
      mimeType:   file.type || null,
      uploadedBy: uid,
      createdAt:  now,
    }).returning());

    return NextResponse.json({ document: doc }, { status: 201 });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'document_upload_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
