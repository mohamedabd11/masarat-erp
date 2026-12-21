import { NextResponse } from 'next/server';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { applyDeposit } from '@/lib/apply-deposit';

interface ApplyBody {
  invoiceId: string;
}

/**
 * Apply a previously-recorded customer deposit (booked to 2300 Customer Deposits
 * via POST /api/receipts/create with no invoiceId) against an outstanding invoice.
 *
 * Journal entry:
 *   Dr 2300  Customer Deposits   (release the advance)
 *      Cr 1120 Accounts Receivable (settle the invoice debt)
 *
 * The receipt's full amount is applied; the invoice's paid amount/status is updated.
 */
export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const { invoiceId } = await request.json() as ApplyBody;
    if (typeof invoiceId !== 'string' || !invoiceId.trim()) {
      return NextResponse.json({ error: 'invoiceId مطلوب' }, { status: 400 });
    }

    const { applyAmount, journalEntryId } = await applyDeposit(agencyId, uid, params.id, invoiceId);
    const result = { voucherId: params.id, invoiceId, appliedHalalas: applyAmount, journalEntryId };
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError)  return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'receipt_apply_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
