import { readOpeningHistory } from '@/lib/customer-opening';
import { unreversedReceipt, customerDocument, refundableCreditAmount } from '@/lib/customer-deposits';
import { NextResponse } from 'next/server';
import { eq, and, desc, count, inArray, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { BUYER_ADDRESS_ERROR_AR, readBuyerAddress } from '@/lib/buyer-address';
import { db, type Tx } from '@/lib/db';
import { auditLog, customers, invoices, bookings, payments, quotes, receiptVouchers } from '@/lib/schema';
import { agencyModuleAllowsFeature, userHasFeature } from '@/lib/user-permissions';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_MANAGER_UP, ROLES_AGENT_UP } from '@/lib/api-auth';

const STATEMENT_LIMIT = 50;
class CustomerVersionConflict extends BusinessError { constructor(){super('تغيرت بيانات العميل في نافذة أخرى. أعد تحميل البيانات قبل حفظ التعديل.',409);} }

export async function GET(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { agencyId, role, permissions, enabledModules = null } = await verifyAuth(request);
    if (new URL(request.url).searchParams.get('view') === 'billing') {
      if (!agencyModuleAllowsFeature(enabledModules, 'invoices') || !userHasFeature(role, permissions, 'invoices')) {
        throw new ApiAuthError('ليس لديك صلاحية الوصول للفواتير', 403);
      }
      return await readForAgency(agencyId, async tx => {
        const [customer] = await tx.select({
          nameAr: customers.nameAr, nameEn: customers.nameEn, phone: customers.phone,
          vatNumber: customers.vatNumber, nationalAddress: customers.nationalAddress,
        }).from(customers).where(and(eq(customers.id, params.id), eq(customers.agencyId, agencyId), eq(customers.isActive, true)));
        return customer ? NextResponse.json({ customer }) : NextResponse.json({ error: 'العميل غير موجود' }, { status: 404 });
      });
    }
    const canReadStatement = agencyModuleAllowsFeature(enabledModules, 'invoices') &&
      userHasFeature(role, permissions, 'invoices') && userHasFeature(role, permissions, 'payments');
    return await readForAgency(agencyId, tx => readCustomer(tx, agencyId, params.id, canReadStatement));
  } catch (err) {
    if (err instanceof ApiAuthError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

async function readCustomer(db: Tx, agencyId: string, id: string, canReadStatement: boolean) {
  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, id), eq(customers.agencyId, agencyId)));

  if (!customer) {
    return NextResponse.json({ error: 'العميل غير موجود' }, { status: 404 });
  }

  if (!canReadStatement) {
    const { openingBalanceHalalas: _openingBalance, ...profile } = customer;
    return NextResponse.json({ customer: profile });
  }

  // Older converted bookings and invoices can lack a customer ID. Follow only
  // durable links within the agency, giving a recorded customer ID precedence.
  const convertedBookings = db.select({ id: quotes.convertedToBookingId }).from(quotes)
    .where(and(eq(quotes.agencyId, agencyId), eq(quotes.customerId, id)));
  const customerBookings = or(eq(bookings.customerId, id),
    and(isNull(bookings.customerId), inArray(bookings.id, convertedBookings)));
  const customerBookingIds = db.select({ id: bookings.id }).from(bookings)
    .where(and(eq(bookings.agencyId, agencyId), customerBookings));
  const viaBooking = and(isNull(invoices.customerId), inArray(invoices.bookingId, customerBookingIds));
  const originalInvoiceIds = db.select({ id: invoices.id }).from(invoices).where(and(
    eq(invoices.agencyId, agencyId), inArray(invoices.type, ['380', '388']), or(eq(invoices.customerId, id), viaBooking),
  ));
  const customerInvoices = or(
    eq(invoices.customerId, id),
    and(isNull(invoices.customerId), inArray(invoices.type, ['381', '383']), inArray(invoices.originalInvoiceId, originalInvoiceIds)),
    and(isNull(invoices.originalInvoiceId), viaBooking),
  );
  const statementInvoices = and(customerInvoices, notInArray(invoices.status, ['cancelled', 'draft']));
  const [invoiceSummary] = await db
    .select({
      totalInvoiced: sql<number>`cast(coalesce(sum(case
        when ${invoices.status} in ('cancelled', 'draft') then 0
        when ${invoices.type} = '381' then -${invoices.totalHalalas}
        else ${invoices.totalHalalas}
      end), 0) as double precision)`,
      outstanding: sql<number>`cast(coalesce(sum(case
        when ${invoices.type} = '381' then 0
        when ${invoices.status} not in ('issued','partial','overdue') then 0
        else greatest(${invoices.totalHalalas} - ${invoices.paidHalalas} - ${invoices.creditedHalalas}, 0)
      end), 0) as double precision)`,
      refundableCredit: sql<number>`cast(coalesce(sum(${refundableCreditAmount}), 0) as double precision)`,
      invoiceCount: count(invoices.id),
      statementCount: sql<string>`count(*) filter (where ${invoices.status} not in ('cancelled', 'draft'))`,
    })
    .from(invoices)
    .where(and(eq(invoices.agencyId, agencyId), customerInvoices));

  const recentInvoices = await db
    .select({
      id:            invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      totalHalalas:  invoices.totalHalalas,
      paidHalalas:   invoices.paidHalalas,
      creditedHalalas: invoices.creditedHalalas,
      type:          invoices.type,
      status:        invoices.status,
      issueDate:     invoices.issueDate,
      createdAt:     invoices.createdAt,
    })
    .from(invoices)
    .where(and(eq(invoices.agencyId, agencyId), statementInvoices))
    .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), desc(invoices.id))
    .limit(STATEMENT_LIMIT);

  const customerInvoiceIds = db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.agencyId, agencyId), customerInvoices));
  const customerPayments = or(
    eq(payments.customerId, id),
    and(isNull(payments.customerId), or(inArray(payments.invoiceId, customerInvoiceIds),
      and(isNull(payments.invoiceId), inArray(payments.bookingId, customerBookingIds)))),
  );
  const [paymentSummary] = await db
    .select({
      totalPaid: sql<number>`cast(coalesce(sum(${payments.amountHalalas}), 0) as double precision)`,
      count: count(),
    })
    .from(payments)
    .where(and(eq(payments.agencyId, agencyId), customerPayments));
  const recentPayments = await db.select({
    id: payments.id, amountHalalas: payments.amountHalalas, date: payments.date, createdAt: payments.createdAt,
    method: payments.method, voucherNumber: payments.voucherNumber,
  }).from(payments).where(and(eq(payments.agencyId, agencyId), customerPayments))
    .orderBy(desc(payments.date), desc(payments.createdAt), desc(payments.id))
    .limit(STATEMENT_LIMIT);

  // Include a customer's unapplied receipts as deposits. A mirrored payment
  // with the same voucher and journal already contributes to the statement.
  const customerReceipts = and(unreversedReceipt(agencyId), or(
    eq(receiptVouchers.customerId, id),
    and(isNull(receiptVouchers.customerId), or(inArray(receiptVouchers.invoiceId, customerInvoiceIds),
      and(isNull(receiptVouchers.invoiceId), inArray(receiptVouchers.bookingId, customerBookingIds)))),
  ), sql`not exists (select 1 from ${payments} where ${payments.agencyId} = ${agencyId} and ${customerPayments}
    and ${payments.voucherNumber} = ${receiptVouchers.voucherNumber}
    and ${payments.journalEntryId} = ${receiptVouchers.journalEntryId})`);
  const [receiptSummary] = await db.select({
    total: sql<string>`sum(${receiptVouchers.amountHalalas})`,
    unapplied: sql<string>`sum(${receiptVouchers.amountHalalas}) filter (where ${receiptVouchers.invoiceId} is null)`,
    count: count(),
  }).from(receiptVouchers).where(and(eq(receiptVouchers.agencyId, agencyId), customerReceipts));
  const recentReceipts = await db.select({
    id: receiptVouchers.id, amountHalalas: receiptVouchers.amountHalalas,
    date: receiptVouchers.date, createdAt: receiptVouchers.createdAt,
    method: receiptVouchers.method, voucherNumber: receiptVouchers.voucherNumber,
    unapplied: sql<boolean>`${receiptVouchers.invoiceId} is null`,
  }).from(receiptVouchers).where(and(eq(receiptVouchers.agencyId, agencyId), customerReceipts))
    .orderBy(desc(receiptVouchers.date), desc(receiptVouchers.createdAt), desc(receiptVouchers.id)).limit(STATEMENT_LIMIT);

  const recentBookings = await db
    .select({
      id:                bookings.id,
      bookingNumber:     bookings.bookingNumber,
      serviceType:       bookings.serviceType,
      status:            bookings.status,
      totalPriceHalalas: bookings.totalPriceHalalas,
      paidHalalas:       bookings.paidHalalas,
      createdAt:         bookings.createdAt,
    })
    .from(bookings)
    .where(and(eq(bookings.agencyId, agencyId), customerBookings))
    .orderBy(desc(bookings.createdAt))
    .limit(10);

  const openingEntries = await readOpeningHistory(db,agencyId,id);
  const totalInvoiced = Number(invoiceSummary?.totalInvoiced ?? 0);
  const totalPaid     = Number(paymentSummary?.totalPaid ?? 0) + Number(receiptSummary?.total ?? 0);

  return NextResponse.json({
    customer,
    statement: {
      totalInvoiced,
      totalPaid,
      unappliedReceiptHalalas: Number(receiptSummary?.unapplied ?? 0),
      openingBalanceHalalas: customer.openingBalanceHalalas,
      outstanding: customer.openingBalanceHalalas + Number(invoiceSummary?.outstanding ?? 0),
      refundableCreditHalalas: Number(invoiceSummary?.refundableCredit ?? 0),
      netBalanceHalalas: customer.openingBalanceHalalas + totalInvoiced - totalPaid,
      invoiceCount: Number(invoiceSummary?.invoiceCount ?? 0),
    },
    appliedReceipts: recentReceipts.filter(receipt => !receipt.unapplied),
    recentReceipts,
    receiptsTruncated: Number(receiptSummary?.count ?? 0) > recentReceipts.length,
    statementTruncated: Number(invoiceSummary?.statementCount ?? 0) > recentInvoices.length
      || Number(paymentSummary?.count ?? 0) > recentPayments.length
      || Number(receiptSummary?.count ?? 0) > recentReceipts.length,
    recentPayments,
    recentInvoices,
    openingEntries,
    recentBookings,
  });
}

export async function PATCH(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { agencyId, role, uid, permissions, enabledModules = null } = await verifyAuth(request);
    assertRole(role, [...ROLES_AGENT_UP]);
    const { id } = params;

    const body = await request.json() as Partial<{
      nameAr: string; nameEn: string; phone: string; email: string;
      nationality: string; nationalId: string; passportNumber: string;
      dateOfBirth: string; notes: string; isActive: boolean;
      openingBalanceHalalas: number; vatNumber: string | null; nationalAddress: unknown; expectedUpdatedAt:string;
    }>;
    const canManageBalance = agencyModuleAllowsFeature(enabledModules, 'accounting') && userHasFeature(role, permissions, 'accounting');
    if (body.openingBalanceHalalas !== undefined && !canManageBalance) {
      return NextResponse.json({ error: 'لا تملك صلاحية تعديل الرصيد الافتتاحي' }, { status: 403 });
    }
    if (body.openingBalanceHalalas !== undefined &&
        (!Number.isInteger(body.openingBalanceHalalas) || body.openingBalanceHalalas < 0)) {
      return NextResponse.json({ error: 'الرصيد الافتتاحي غير صالح' }, { status: 400 });
    }
    if (body.nameAr !== undefined && !body.nameAr?.trim()) {
      return NextResponse.json({ error: 'الاسم مطلوب' }, { status: 400 });
    }
    let vatNumber: string | null | undefined;
    if (body.vatNumber !== undefined) {
      if (body.vatNumber !== null && typeof body.vatNumber !== 'string') {
        return NextResponse.json({ error: 'الرقم الضريبي غير صالح' }, { status: 400 });
      }
      const trimmed = body.vatNumber?.trim();
      if (trimmed && !/^3\d{14}$/.test(trimmed)) {
        return NextResponse.json({ error: 'الرقم الضريبي للعميل يجب أن يكون 15 خانة ويبدأ بـ 3' }, { status: 400 });
      }
      vatNumber = trimmed || null;
    }
    const nationalAddress = readBuyerAddress(body.nationalAddress);
    if (body.nationalAddress != null && !nationalAddress) throw new BusinessError(BUYER_ADDRESS_ERROR_AR, 422);

    // Allowlist editable fields — never spread the raw body. creditLimitHalalas
    // is intentionally excluded so a low-privilege agent cannot raise their own
    // customer's credit limit (which would bypass the invoices/create gate);
    // agencyId/id are immutable.
    const patch: Record<string, unknown> = { updatedAt: new Date() };
    for (const k of ['nameAr', 'nameEn', 'phone', 'email', 'nationality', 'nationalId', 'passportNumber', 'dateOfBirth', 'notes', 'isActive', 'openingBalanceHalalas'] as const) {
      if (body[k] !== undefined) patch[k] = body[k];
    }
    if (vatNumber !== undefined) patch['vatNumber'] = vatNumber;
    if (body.nationalAddress !== undefined) patch['nationalAddress'] = nationalAddress;
    const updated = await db.transaction(async tx => {
      if (vatNumber) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`customer-contact:${agencyId}`}, 0))`);
      const [existing] = await tx.select().from(customers)
        .where(and(eq(customers.id, id), eq(customers.agencyId, agencyId))).for('update');
      if (!existing) return null;
      if(body.openingBalanceHalalas!==undefined&&body.openingBalanceHalalas!==existing.openingBalanceHalalas)throw new BusinessError('تعديل الرصيد يتطلب مستند افتتاحي أو عكسًا عبر مساره المخصص؛ لا تعديل مباشر على ملف العميل',422);
      const version=body.expectedUpdatedAt;
      if(version!==undefined&&(typeof version!=='string'||!Number.isFinite(Date.parse(version))))throw new BusinessError('نسخة بيانات العميل غير صالحة',400);
      if(version!==undefined&&Date.parse(version)!==existing.updatedAt.getTime())throw new CustomerVersionConflict();
      if(version===undefined&&['nameAr','nameEn','phone','email','vatNumber','nationalAddress'].every(key=>key in body))throw new BusinessError('أعد تحميل نموذج العميل للحصول على نسخة حديثة قبل الحفظ',428);
      patch.updatedAt=new Date(Math.max(Date.now(),existing.updatedAt.getTime()+1));
      if (vatNumber && vatNumber !== existing.vatNumber) {
        const [duplicate] = await tx.select({ id: customers.id }).from(customers).where(and(
          eq(customers.agencyId, agencyId), eq(customers.vatNumber, vatNumber), ne(customers.id, id),
        )).limit(1);
        if (duplicate) throw new BusinessError('الرقم الضريبي مسجل لعميل آخر.', 409);
      }
      const [saved] = await tx.update(customers).set(patch as Partial<typeof customers.$inferInsert>)
        .where(and(eq(customers.id, id), eq(customers.agencyId, agencyId))).returning();
      if (!saved) return null;
      const fields = Object.keys(patch).filter(key => key !== 'updatedAt') as (keyof typeof saved)[];
      const changed = fields.filter(key => key === 'nationalAddress'
        ? JSON.stringify(readBuyerAddress(saved[key])) !== JSON.stringify(readBuyerAddress(existing[key]))
        : saved[key] !== existing[key]);
      if (changed.length) {
        // Keep identity and document numbers out of the audit payload.
        await tx.insert(auditLog).values({
          id: crypto.randomUUID(), agencyId, userId: uid, action: 'update', resource: 'customer', resourceId: id,
          before: { nameAr: existing.nameAr, nameEn: existing.nameEn },
          after: { nameAr: saved.nameAr, nameEn: saved.nameEn, changedFields: changed },
        });
      }
      return saved;
    });
    if (!updated) return NextResponse.json({ error: 'العميل غير موجود' }, { status: 404 });
    return NextResponse.json({ success: true, customer: { ...updated, openingBalanceHalalas: canManageBalance ? updated.openingBalanceHalalas : undefined } });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message, ...(err instanceof CustomerVersionConflict?{code:'customer_version_conflict'}:{}) }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: { id: string } },
) {
  try {
    const { agencyId, role, uid } = await verifyAuth(request);
    assertRole(role, [...ROLES_MANAGER_UP]);
    const { id } = params;
    const blocked = 'لا يمكن حذف العميل لوجود رصيد أو مستندات مرتبطة به. يمكنك تعطيل السجل مع الاحتفاظ بتاريخه.';
    return await withAgencyContext(agencyId, async tx => {
      const [existing] = await tx.select().from(customers)
        .where(and(eq(customers.id, id), eq(customers.agencyId, agencyId))).for('update');
      if (!existing) return NextResponse.json({ error: 'العميل غير موجود' }, { status: 404 });
      const [linked] = await tx.select({ id: invoices.id }).from(invoices)
        .where(and(customerDocument(agencyId, id), eq(invoices.agencyId, agencyId))).limit(1);
      const openingHistory = await readOpeningHistory(tx,agencyId,id);
      if (existing.openingBalanceHalalas !== 0 || linked || openingHistory.length) {
        throw new BusinessError(blocked, 422);
      }
      await tx.delete(customers).where(and(eq(customers.id, id), eq(customers.agencyId, agencyId)));
      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'delete', resource: 'customer',
        resourceId: id, before: { nameAr: existing.nameAr },
      });
      return NextResponse.json({ success: true });
    });
  } catch (err) {
    const cause = (err as { code?: string; cause?: { code?: string } } | null);
    if (cause?.code === '23503' || cause?.cause?.code === '23503') {
      return NextResponse.json({
        error: 'لا يمكن حذف العميل لوجود مستندات مرتبطة به. يمكنك تعطيل السجل مع الاحتفاظ بتاريخه.',
      }, { status: 422 });
    }
    if (err instanceof ApiAuthError || err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
