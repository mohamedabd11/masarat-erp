import { NextResponse } from 'next/server';
import { eq, and, ne, isNull } from 'drizzle-orm';
import { db } from '@/lib/db';
import { quotes } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, ROLES_AGENT_UP } from '@/lib/api-auth';
import { isQuoteExpired, presentQuote } from '@/lib/quote-presentation';

import { bookingVisibility, presentBookingData } from '@/lib/booking-visibility';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    const [quote] = await db.select().from(quotes).where(and(eq(quotes.id, params.id), eq(quotes.agencyId, agencyId)));
    if (!quote) return NextResponse.json({ error: 'عرض السعر غير موجود' }, { status: 404 });
    return NextResponse.json({ quote: presentBookingData(presentQuote(quote), bookingVisibility(role, permissions)) });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'تعذّر تحميل المستند' }, { status: 500 });
  }
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  try {
    const { agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_AGENT_UP]);
    const body = await request.json() as Record<string, unknown>;
    const now  = new Date();

    const [existing] = await db
      .select({ status: quotes.status, convertedToBookingId: quotes.convertedToBookingId, validUntil: quotes.validUntil })
      .from(quotes)
      .where(and(eq(quotes.id, params.id), eq(quotes.agencyId, agencyId)));
    if (!existing) return NextResponse.json({ error: 'عرض السعر غير موجود' }, { status: 404 });

    const status = typeof body['status'] === 'string' ? body['status'] : '';
    const allowedStatuses = new Set(['draft', 'sent', 'accepted', 'rejected', 'expired']);
    if (existing.status === 'converted' || existing.convertedToBookingId) {
      return NextResponse.json({ error: 'لا يمكن تعديل عرض سعر تم تحويله إلى حجز' }, { status: 422 });
    }
    if (status === 'converted') {
      return NextResponse.json({ error: 'يجب تحويل عرض السعر عبر مسار إنشاء الحجز' }, { status: 422 });
    }
    if (!allowedStatuses.has(status)) {
      return NextResponse.json({ error: 'حالة عرض السعر غير صالحة' }, { status: 400 });
    }
    if (['accepted', 'sent'].includes(status) && (existing.status === 'expired' || isQuoteExpired(existing.validUntil, now))) {
      return NextResponse.json({ error: 'انتهت صلاحية عرض السعر. أنشئ عرضًا جديدًا قبل القبول أو الإرسال' }, { status: 422 });
    }

    // Recheck after any concurrent conversion releases its quote row lock.
    const [updated] = await db
      .update(quotes)
      .set({ status, updatedAt: now })
      .where(and(eq(quotes.id, params.id), eq(quotes.agencyId, agencyId),
        ne(quotes.status, 'converted'), isNull(quotes.convertedToBookingId)))
      .returning({ id: quotes.id });
    if (!updated) {
      return NextResponse.json({ error: 'لا يمكن تعديل عرض سعر تم تحويله إلى حجز' }, { status: 422 });
    }

    return NextResponse.json({ success: true });
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
