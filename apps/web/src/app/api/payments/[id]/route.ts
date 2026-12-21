import { NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { db } from '@/lib/db';
import { payments, receiptVouchers } from '@/lib/schema';
import { verifyAuth, ApiAuthError } from '@/lib/api-auth';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId } = await verifyAuth(request);
    const [payment] = await db.select().from(payments)
      .where(and(eq(payments.id, params.id), eq(payments.agencyId, agencyId)));
    if (payment) return NextResponse.json({ payment });

    // The print page accepts IDs from both the payment and voucher lists.
    const [voucher] = await db.select().from(receiptVouchers)
      .where(and(eq(receiptVouchers.id, params.id), eq(receiptVouchers.agencyId, agencyId)));
    if (!voucher) return NextResponse.json({ error: 'غير موجود' }, { status: 404 });
    const [reversal] = await db.select({ id: receiptVouchers.id }).from(receiptVouchers)
      .where(and(eq(receiptVouchers.originalVoucherId, params.id), eq(receiptVouchers.agencyId, agencyId)));
    return NextResponse.json({ payment: { ...voucher, reversed: Boolean(reversal) } });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
