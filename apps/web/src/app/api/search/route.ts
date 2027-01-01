import { NextResponse } from 'next/server';
import { and, desc, eq, ilike, or } from 'drizzle-orm';
import { verifyAuth, handleApiError } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { checkFeature } from '@/lib/feature-access';
import { agencyModuleAllowsFeature, userHasFeature } from '@/lib/user-permissions';
import { bookings, customers, employees, invoices, journalEntries, suppliers } from '@/lib/schema';

const LIMIT = 6;

export async function GET(request: Request) {
  try {
    const { agencyId, role, permissions, enabledModules = null } = await verifyAuth(request);
    const q = new URL(request.url).searchParams.get('q')?.trim() ?? '';
    if (q.length < 2 || q.length > 100) return NextResponse.json({ results: [] });
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;

    const results = await readForAgency(agencyId, async tx => {
      const sections = {
        bookings: () => tx.select({ id: bookings.id, number: bookings.bookingNumber, nameAr: bookings.customerNameAr, nameEn: bookings.customerNameEn })
          .from(bookings).where(and(eq(bookings.agencyId, agencyId), or(ilike(bookings.bookingNumber, pattern), ilike(bookings.customerNameAr, pattern), ilike(bookings.customerNameEn, pattern))))
          .orderBy(desc(bookings.createdAt)).limit(LIMIT),
        invoices: () => tx.select({ id: invoices.id, number: invoices.invoiceNumber, nameAr: invoices.buyerNameAr, nameEn: invoices.buyerNameEn })
          .from(invoices).where(and(eq(invoices.agencyId, agencyId), or(ilike(invoices.invoiceNumber, pattern), ilike(invoices.buyerNameAr, pattern), ilike(invoices.buyerNameEn, pattern))))
          .orderBy(desc(invoices.createdAt)).limit(LIMIT),
        accounting: () => tx.select({
          id: journalEntries.id, number: journalEntries.entryNumber,
          nameAr: journalEntries.descriptionAr, nameEn: journalEntries.descriptionEn,
        }).from(journalEntries)
          .where(and(eq(journalEntries.agencyId, agencyId), ilike(journalEntries.entryNumber, pattern)))
          .orderBy(desc(journalEntries.date), desc(journalEntries.createdAt)).limit(LIMIT),
        customers: () => tx.select({ id: customers.id, nameAr: customers.nameAr, nameEn: customers.nameEn })
          .from(customers).where(and(eq(customers.agencyId, agencyId), or(ilike(customers.nameAr, pattern), ilike(customers.nameEn, pattern), ilike(customers.phone, pattern))))
          .orderBy(desc(customers.createdAt)).limit(LIMIT),
        suppliers: () => tx.select({ id: suppliers.id, nameAr: suppliers.nameAr, nameEn: suppliers.nameEn })
          .from(suppliers).where(and(eq(suppliers.agencyId, agencyId), or(ilike(suppliers.nameAr, pattern), ilike(suppliers.nameEn, pattern))))
          .orderBy(desc(suppliers.createdAt)).limit(LIMIT),
        employees: () => tx.select({ id: employees.id, number: employees.employeeNumber, nameAr: employees.nameAr, nameEn: employees.nameEn })
          .from(employees).where(and(eq(employees.agencyId, agencyId), or(ilike(employees.employeeNumber, pattern), ilike(employees.nameAr, pattern), ilike(employees.nameEn, pattern))))
          .orderBy(desc(employees.createdAt)).limit(LIMIT),
      };
      const groups = await Promise.all((Object.keys(sections) as (keyof typeof sections)[]).map(async section => {
        if (!agencyModuleAllowsFeature(enabledModules, section) || !userHasFeature(role, permissions, section) ||
            !await checkFeature(agencyId, section, tx)) return [];
        const rows = await sections[section]();
        return rows.map(row => ({ ...row, section }));
      }));
      return groups.flat();
    });
    return NextResponse.json({ results }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    return handleApiError(err, 'global_search_failed');
  }
}
