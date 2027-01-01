import { and, eq } from 'drizzle-orm';
import type { Tx } from './db';
import type { FeatureKey } from './plan-features';
import { bookings, groupTrips, customers, suppliers } from './schema';
import { BusinessError } from './api-auth';
import { requireFeature } from './feature-access';
import { userHasFeature } from './user-permissions';

export const documentStorageReady = () => !!(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);

export async function assertDocumentAccess(tx: Pick<Tx, 'select'>, agencyId: string, role: string, permissions: FeatureKey[] | null, entityType: string, entityId: string) {
  const table = { booking: bookings, group_trip: groupTrips, customer: customers, supplier: suppliers }[entityType];
  const feature = { booking: 'bookings', group_trip: 'bookings', customer: 'customers', supplier: 'suppliers' }[entityType] as FeatureKey | undefined;
  if (!table || !feature) throw new BusinessError('نوع الكيان غير صالح', 400);
  if (!userHasFeature(role, permissions ?? null, feature)) throw new BusinessError('ليس لديك صلاحية للوصول إلى مستندات هذا القسم', 403);
  await requireFeature(agencyId, feature, tx as Tx);
  const [entity] = await tx.select({ id: table.id }).from(table).where(and(eq(table.agencyId, agencyId), eq(table.id, entityId)));
  if (!entity) throw new BusinessError('السجل غير موجود في هذه الوكالة', 404);
}

export function documentBlobAccess(url: string, agencyId: string): 'private' | 'public' {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.blob.vercel-storage.com') || decodeURIComponent(parsed.pathname.split('/')[1] ?? '') !== agencyId) {
    throw new BusinessError('مسار ملف المستند غير صالح', 422);
  }
  return parsed.hostname.endsWith('.private.blob.vercel-storage.com') ? 'private' : 'public';
}
