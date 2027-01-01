import { and, eq, inArray, desc } from 'drizzle-orm';
import type { Tx } from './db';
import { agencies, bookings, invoices, type GroupTrip, type GroupTripMember } from './schema';
import { groupPriceAmounts } from './group-pricing';
import { invoiceOutstanding, refundableCustomerCredit } from './invoice-presentation';

export async function presentGroupMembers(tx: Tx, agencyId: string, trip: GroupTrip, members: GroupTripMember[], finance: boolean) {
  if (!finance) return members.map(({ bookingId, enteredPriceHalalas: _price, priceIncludesVatSnapshot: _basis, ...member }) => ({ ...member, hasBillingDocument: !!bookingId }));
  const [agency] = await tx.select({ registered: agencies.isVatRegistered, rate: agencies.vatRate }).from(agencies).where(eq(agencies.id, agencyId));
  const ids = members.map(m => m.bookingId).filter((id): id is string => !!id);
  const savedBookings = ids.length ? await tx.select().from(bookings).where(and(eq(bookings.agencyId, agencyId), inArray(bookings.id, ids))) : [];
  const documents = ids.length ? await tx.select().from(invoices).where(and(eq(invoices.agencyId, agencyId), inArray(invoices.bookingId, ids), inArray(invoices.type, ['380','388']), inArray(invoices.status, ['issued','partial','paid','overdue','credit_noted','refunded'])))
    .orderBy(desc(invoices.createdAt)) : [];
  let estimate: number | null = null;
  if (agency && typeof trip.priceIncludesVat === 'boolean') estimate = groupPriceAmounts(trip.pricePerPersonHalalas, trip.priceIncludesVat, agency.registered, agency.rate ?? 15).total;
  return members.map(member => {
    const booking = savedBookings.find(row => row.id === member.bookingId);
    const invoice = documents.find(row => row.bookingId === member.bookingId);
    return { ...member, hasBillingDocument: !!member.bookingId, billing: {
      bookingId: member.bookingId, invoiceId: invoice?.id ?? null, invoiceNumber: invoice?.invoiceNumber ?? null,
      customerId: invoice?.customerId ?? booking?.customerId ?? null, customerName: invoice?.buyerNameAr ?? booking?.customerNameAr ?? null,
      invoiceStatus: invoice?.status ?? null, totalHalalas: invoice?.totalHalalas ?? booking?.totalPriceHalalas ?? (member.status === 'cancelled' ? 0 : estimate),
      paidHalalas: invoice?.paidHalalas ?? 0, creditedHalalas: invoice?.creditedHalalas ?? 0,
      dueHalalas: invoice ? invoiceOutstanding(invoice) : 0, refundableCreditHalalas: invoice ? refundableCustomerCredit(invoice) : 0,
    } };
  });
}
