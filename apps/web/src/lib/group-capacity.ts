import { and, eq, ne, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { groupTripMembers } from './schema';
import { BusinessError } from './api-auth';
/** Caller holds the parent group's update lock before changing membership/capacity. */
export async function assertGroupCapacity(tx: Tx, agencyId: string, groupId: string, capacity: number | null, additional: number) {
 if (capacity == null) return;
 const [row] = await tx.select({ count: sql<number>`count(*)::int` }).from(groupTripMembers)
  .where(and(eq(groupTripMembers.agencyId, agencyId), eq(groupTripMembers.groupTripId, groupId), ne(groupTripMembers.status, 'cancelled')));
 if (Number(row?.count ?? 0) + additional > capacity) throw new BusinessError('لا توجد مقاعد كافية ضمن الطاقة الاستيعابية للمجموعة', 409);
}
