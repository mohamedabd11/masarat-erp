import { NextResponse } from 'next/server';
import { and, eq } from 'drizzle-orm';
import { assertRole, BusinessError, handleApiError, ROLES_ACCOUNTANT_UP, verifyAuth } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { requireFeature } from '@/lib/feature-access';
import { agencies, invoices } from '@/lib/schema';
import { submitInvoiceToZatca } from '@/lib/zatca-einvoice';

export async function POST(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const environment = await readForAgency(agencyId, async tx => {
      await requireFeature(agencyId, 'invoices', tx);
      const [invoice] = await tx.select({ id: invoices.id, status: invoices.status }).from(invoices)
        .where(and(eq(invoices.agencyId, agencyId), eq(invoices.id, params.id)));
      if (!invoice) throw new BusinessError('الفاتورة غير موجودة', 404);
      if (['draft', 'cancelled'].includes(invoice.status)) throw new BusinessError('الفاتورة غير قابلة للإرسال.', 422);
      const [agency] = await tx.select({ environment: agencies.zatcaEnvironment }).from(agencies)
        .where(eq(agencies.id, agencyId));
      return agency?.environment ?? 'simulation';
    });
    const { status, submitted, reason } = await submitInvoiceToZatca(agencyId, params.id);
    const reasons: Record<string, string> = {
      'agency not production-onboarded': 'onboarding_required',
      'missing ZATCA credentials': 'credentials_missing',
      'buyer address missing': 'buyer_address_missing',
      'submission pending': 'pending',
      'already submitted or pending': 'pending',
      'already submitted': 'already_submitted',
      'not an e-invoice': 'not_eligible',
      'unsupported invoice type': 'not_eligible',
      'invoice environment mismatch': 'environment_mismatch',
      'invoice VAT mismatch': 'vat_mismatch',
      'production disabled in preview': 'production_disabled',
    };
    return NextResponse.json({ status, submitted, environment, code: reason ? reasons[reason] ?? 'submission_error' : null });
  } catch (err) {
    return handleApiError(err, 'invoice_zatca_request_failed');
  }
}
