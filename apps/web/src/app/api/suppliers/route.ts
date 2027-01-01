import { NextResponse } from 'next/server';
import { and, eq, desc, count } from 'drizzle-orm';
import { db } from '@/lib/db';
import { suppliers } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_AGENT_UP } from '@/lib/api-auth';
import { validateSupplierFields } from '@/lib/profile-validation';
import { userHasFeature } from '@/lib/user-permissions';
import { logAudit } from '@/lib/audit';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    const canViewBalance = userHasFeature(role, permissions, 'accounting');
    const url      = new URL(request.url);
    const page     = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset   = (page - 1) * pageSize;
    const id = url.searchParams.get('id');
    const scope = and(eq(suppliers.agencyId, agencyId), id ? eq(suppliers.id, id) : undefined);

    const [{ total }] = await db.select({ total: count(suppliers.id) })
      .from(suppliers).where(scope);

    const rows = await db.select().from(suppliers)
      .where(scope)
      .orderBy(desc(suppliers.createdAt))
      .limit(pageSize)
      .offset(offset);

    return NextResponse.json({
      suppliers: rows.map(row => ({ ...row, balanceHalalas: canViewBalance ? row.balanceHalalas : undefined })),
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_AGENT_UP]);
    const body = await request.json() as {
      nameAr: string; nameEn?: string; type?: string; phone?: string;
      email?: string; vatNumber?: string; notes?: string;
    };
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'بيانات المورد غير صالحة' }, { status: 400 });
    const issue = validateSupplierFields(body, true);
    if (issue) return NextResponse.json({ error: issue }, { status: 400 });
    const id = crypto.randomUUID();
    await db.transaction(async (tx) => {
      await tx.insert(suppliers).values({ id, agencyId, nameAr: body.nameAr, nameEn: body.nameEn ?? null, type: body.type ?? null, phone: body.phone ?? null, email: body.email ?? null, vatNumber: body.vatNumber ?? null, notes: body.notes ?? null });
    });
    await logAudit({ agencyId, userId: uid, action: 'create', resource: 'supplier', resourceId: id, after: { nameAr: body.nameAr, type: body.type } });
    return NextResponse.json({ success: true, id });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
