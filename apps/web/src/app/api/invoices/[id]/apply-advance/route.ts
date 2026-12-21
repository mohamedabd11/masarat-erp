/**
 * POST /api/invoices/[id]/apply-advance
 *
 * Applies an existing receipt voucher (advance deposit sitting in account 2300)
 * against this invoice's accounts-receivable balance.
 *
 * IFRS 15 entry produced:
 *   Dr. Customer Deposits (2300)   = applyAmount
 *   Cr. Accounts Receivable (1120) = applyAmount
 *
 * This reclassifies the contract liability into a payment against AR,
 * reducing the amount the customer still owes on the invoice.
 */
import { NextResponse } from 'next/server';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { applyDeposit } from '@/lib/apply-deposit';
import { logAudit } from '@/lib/audit';

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);

    const body = await request.json() as { voucherId: string; amountHalalas?: number };
    if (typeof body.voucherId !== 'string' || !body.voucherId.trim()) {
      return NextResponse.json({ error: 'voucherId مطلوب' }, { status: 400 });
    }
    if (
      body.amountHalalas !== undefined &&
      (!Number.isSafeInteger(body.amountHalalas) || body.amountHalalas <= 0)
    ) {
      return NextResponse.json({ error: 'مبلغ التطبيق غير صالح' }, { status: 400 });
    }

    const result = await applyDeposit(agencyId, uid, body.voucherId, params.id, body.amountHalalas);

    await logAudit({
      agencyId, userId: uid, action: 'update', resource: 'invoice', resourceId: params.id,
      after: { action: 'apply_advance', voucherId: body.voucherId, applyAmount: result.applyAmount },
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'apply_advance_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
