import { and, eq, ilike, or } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { BusinessError, handleApiError, verifyAuth, authCanAccessFeature, ROLES_AGENT_UP } from './api-auth';
import { userHasFeature } from './user-permissions';
import type { Tx } from './db';
import { suppliers } from './schema';
import { readForAgency } from './db-context';

export function parseSupplierId(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') throw new BusinessError('معرّف المورد غير صالح', 400);
  return value.trim() || null;
}

export async function lockActiveSupplier(tx: Tx, agencyId: string, id: string, lock: 'share' | 'update' = 'share') {
  const [supplier] = await tx.select({ id: suppliers.id, nameAr: suppliers.nameAr, balanceHalalas: suppliers.balanceHalalas }).from(suppliers)
    .where(and(eq(suppliers.agencyId, agencyId), eq(suppliers.id, id), eq(suppliers.isActive, true)))
    .for(lock);
  if (!supplier) throw new BusinessError('المورد غير موجود أو غير نشط في هذه الوكالة', 404);
  return supplier;
}

// Each caller's route is gated by its own feature. Return only the identity needed for selection.
export async function getSupplierOptions(request: Request) {
  try {
    const auth = await verifyAuth(request);
    const { agencyId, role } = auth;
    const bookingSelection = new URL(request.url).pathname === '/api/bookings/supplier-options' && ROLES_AGENT_UP.some(allowed => allowed === role) && authCanAccessFeature(auth, 'bookings');
    if (!bookingSelection && !authCanAccessFeature(auth, 'suppliers') && !authCanAccessFeature(auth, 'supplier_payments')) throw new BusinessError('ليس لديك صلاحية لعرض الموردين', 403);
    const query = new URL(request.url).searchParams.get('q')?.trim().slice(0, 80) ?? '';
    const term = '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
    const options = await readForAgency(agencyId, tx => tx.select({ id: suppliers.id, nameAr: suppliers.nameAr, nameEn: suppliers.nameEn })
      .from(suppliers).where(and(eq(suppliers.agencyId, agencyId), eq(suppliers.isActive, true),
        or(ilike(suppliers.nameAr, term), ilike(suppliers.nameEn, term), ilike(suppliers.id, term))))
      .orderBy(suppliers.nameAr, suppliers.id).limit(50));
    return NextResponse.json({ suppliers: options });
  } catch (err) {
    return handleApiError(err, 'supplier_options_failed');
  }
}
