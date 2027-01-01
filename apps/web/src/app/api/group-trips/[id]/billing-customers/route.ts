import { and, eq, ilike, or } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { verifyAuth, BusinessError, handleApiError } from '@/lib/api-auth';
import { requireFeature } from '@/lib/feature-access';
import { readForAgency } from '@/lib/db-context';
import { customers, groupTrips } from '@/lib/schema';
import { agencyModuleAllowsFeature, userHasFeature } from '@/lib/user-permissions';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, permissions, enabledModules } = await verifyAuth(request);
    if ((!userHasFeature(role, permissions ?? null, 'invoices') || !agencyModuleAllowsFeature(enabledModules ?? null, 'invoices'))) throw new BusinessError('ليس لديك صلاحية لاختيار عميل الفاتورة', 403);
    const q = (new URL(request.url).searchParams.get('q') ?? '').trim().slice(0,100);
    const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
    return await readForAgency(agencyId, async tx => {
      await requireFeature(agencyId, 'invoices', tx);
      const [trip] = await tx.select({ id: groupTrips.id }).from(groupTrips).where(and(eq(groupTrips.id, params.id), eq(groupTrips.agencyId, agencyId)));
      if (!trip) throw new BusinessError('المجموعة غير موجودة', 404);
      const rows = await tx.select({ id: customers.id, nameAr: customers.nameAr, nameEn: customers.nameEn, phone: customers.phone })
        .from(customers).where(and(eq(customers.agencyId, agencyId), eq(customers.isActive, true), or(ilike(customers.nameAr, pattern), ilike(customers.nameEn, pattern), ilike(customers.phone, pattern)))).orderBy(customers.nameAr).limit(8);
      return NextResponse.json({ customers: rows });
    });
  } catch (error) { return handleApiError(error, 'group_billing_customers_failed'); }
}
