import { and, eq, inArray, sql } from 'drizzle-orm';
import { BusinessError } from './api-auth';
import type { Tx } from './db';
import { customers, invoices } from './schema';

// Serialize new exposure on one customer. The following SELECT must run
// separately so READ COMMITTED sees documents posted while waiting for the lock.
export async function checkCustomerCredit(tx: Tx, agencyId: string, customerId: string, charge: number) {
  const [customer] = await tx.select({
    creditLimitHalalas: customers.creditLimitHalalas, vatNumber: customers.vatNumber,
    nationalAddress: customers.nationalAddress,
    openingBalanceHalalas: customers.openingBalanceHalalas,
  }).from(customers).where(and(eq(customers.id, customerId), eq(customers.agencyId, agencyId))).for('update');
  if (!customer) throw new BusinessError('العميل غير موجود', 404);
  const limit = customer.creditLimitHalalas;
  if (limit === 0) return customer;

  const [row] = await tx.select({
    outstanding: sql<string>`coalesce(sum(greatest(0, ${invoices.totalHalalas} - ${invoices.paidHalalas} - ${invoices.creditedHalalas})), 0)`,
  }).from(invoices).where(and(
    eq(invoices.customerId, customerId), eq(invoices.agencyId, agencyId),
    inArray(invoices.type, ['380', '388', '383']),
    inArray(invoices.status, ['issued', 'partial', 'overdue']),
  ));
  const outstanding = Number(row?.outstanding ?? 0) + (customer.openingBalanceHalalas ?? 0);
  if (!Number.isSafeInteger(outstanding) || outstanding < 0 || !Number.isSafeInteger(limit) || limit < 0) {
    throw new BusinessError('تعذر التحقق من الرصيد المستحق للعميل', 422);
  }
  if (charge > limit - outstanding) {
    throw new BusinessError(
      `تجاوز حد الائتمان. المستحق ${(outstanding / 100).toFixed(2)} ر.س والمبلغ الجديد ${(charge / 100).toFixed(2)} ر.س والحد ${(limit / 100).toFixed(2)} ر.س`, 400,
    );
  }
  return customer;
}
