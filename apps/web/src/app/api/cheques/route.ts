import { userHasFeature, type FeatureKey } from '@/lib/user-permissions';
import { GL } from '@/lib/gl-accounts';
import { incomingParts, applyIncoming, chequeVoucherId, createChequeVoucher } from '@/lib/cheque-allocation';
import { moveFunds, treasuryAccount } from '@/lib/treasury';
import { isStrictIsoDate } from '@/lib/report-dates';
import { NextResponse } from 'next/server';
import { eq, desc, count, and, sql, inArray, ilike, or } from 'drizzle-orm';
import { db } from '@/lib/db';
import { cheques, journalEntries, journalLines, invoices, suppliers, customers } from '@/lib/schema';
import { verifyAuth, assertRole, BusinessError, ApiAuthError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { getNextJournalNumber, getNextPaymentVoucherNumber, getNextReceiptNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';

function checkAllocationAccess(role: string, permissions: FeatureKey[] | null, incoming: boolean) {
  const needed: FeatureKey[] = incoming ? ['invoices', 'receipt_vouchers'] : ['suppliers', 'supplier_payments'];
  if (!needed.every(key => userHasFeature(role, permissions, key))) {
    throw new ApiAuthError('ليست لديك صلاحية الاطلاع على الذمة وإصدار السند المرتبط', 403);
  }
}

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

export async function GET(request: Request) {
  try {
    const { agencyId, role, permissions } = await verifyAuth(request);
    const url      = new URL(request.url);
    const direction = url.searchParams.get('targets');
    if (direction) {
      assertRole(role, [...ROLES_ACCOUNTANT_UP]);
      checkAllocationAccess(role, permissions, direction === 'incoming');
      const term = '%' + (url.searchParams.get('q') ?? '').trim().slice(0, 80).replace(/[\\%_]/g, '\\$&') + '%';
      if (direction === 'incoming') {
        const due = sql<number>`${invoices.totalHalalas} - ${invoices.paidHalalas} - ${invoices.creditedHalalas}`.mapWith(Number);
        const targets = await db.select({ id: invoices.id, customerId: invoices.customerId, name: sql<string>`coalesce(${customers.nameAr}, ${invoices.buyerNameAr}, ${invoices.invoiceNumber})`,
          number: invoices.invoiceNumber, amount: due }).from(invoices)
          .leftJoin(customers, and(eq(customers.id, invoices.customerId), eq(customers.agencyId, agencyId)))
          .where(and(eq(invoices.agencyId, agencyId), inArray(invoices.type, ['380','388','383']),
            inArray(invoices.status, ['issued','partial','overdue']), sql`${due} > 0`,
            or(ilike(customers.nameAr, term), ilike(customers.nameEn, term), ilike(invoices.buyerNameAr, term),
              ilike(invoices.buyerNameEn, term), ilike(invoices.invoiceNumber, term))))
          .orderBy(desc(invoices.issueDate), desc(invoices.createdAt), invoices.id).limit(50);
        return NextResponse.json({ targets });
      }
      if (direction !== 'outgoing') throw new BusinessError('نوع الشيك غير صالح');
      const targets = await db.select({ id: suppliers.id, name: suppliers.nameAr, amount: suppliers.balanceHalalas })
        .from(suppliers).where(and(eq(suppliers.agencyId, agencyId), eq(suppliers.isActive, true),
          or(ilike(suppliers.nameAr, term), ilike(suppliers.nameEn, term), ilike(suppliers.id, term))))
        .orderBy(suppliers.nameAr, suppliers.id).limit(50);
      return NextResponse.json({ targets });
    }
    const page     = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset   = (page - 1) * pageSize;

    const [{ total }] = await db.select({ total: count(cheques.id) })
      .from(cheques).where(eq(cheques.agencyId, agencyId));

    const rows = await db
      .select()
      .from(cheques)
      .where(eq(cheques.agencyId, agencyId))
      .orderBy(desc(cheques.createdAt))
      .limit(pageSize)
      .offset(offset);
    return NextResponse.json({
      cheques: rows,
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role, permissions } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const body = await request.json() as {
      bankAccountId?: string;
      chequeNumber: string; bankName?: string; amountHalalas: number;
      type: string; status?: string; issueDate?: string; dueDate?: string;
      allocations?: unknown; customerId?: string; invoiceId?: string; supplierId?: string; supplierAdvance?: boolean; notes?: string;
    };
    if (typeof body.chequeNumber !== 'string' || !body.chequeNumber.trim()) return NextResponse.json({ error: 'رقم الشيك مطلوب' }, { status: 400 });
    if (!body.amountHalalas) return NextResponse.json({ error: 'المبلغ مطلوب' }, { status: 400 });
    if (!Number.isSafeInteger(body.amountHalalas) || body.amountHalalas <= 0) {
      return NextResponse.json({ error: 'المبلغ غير صالح' }, { status: 400 });
    }

    const chequeType = body.type ?? 'incoming';
    const today = new Date().toISOString().slice(0,10);
    const date = body.issueDate ?? today;
    if (!['incoming','outgoing'].includes(chequeType) || (body.status ?? 'pending') !== 'pending' ||
        !isStrictIsoDate(date) || date > today || (body.dueDate != null && (!isStrictIsoDate(body.dueDate) || body.dueDate < date))) {
      throw new BusinessError('تحقق من نوع الشيك وحالته وتواريخه', 400);
    }
    const incoming = chequeType === 'incoming';
    checkAllocationAccess(role, permissions, incoming);
    const validId = (v: unknown) => typeof v === 'string' && !!v.trim();
    if (incoming ? ((body.customerId != null && !validId(body.customerId)) || body.supplierId != null || body.supplierAdvance)
      : (!validId(body.supplierId) || body.allocations !== undefined || body.invoiceId != null || body.customerId != null)) {
      throw new BusinessError('حدد فاتورة العميل للشيك الوارد أو المورد للشيك الصادر', 422);
    }
    const parts = incoming ? incomingParts(body.invoiceId, body.allocations, body.amountHalalas) : null;
    const id = crypto.randomUUID();
    const number = body.chequeNumber.trim();
    await db.transaction(async tx => {
      await assertPeriodOpen(agencyId, date, tx);
      const allocation = parts
        ? await applyIncoming(tx, agencyId, parts, body.customerId ?? null, date) : null;
      const account = await treasuryAccount(tx, agencyId, 'bank_transfer', body.bankAccountId);
      if (!account) throw new BusinessError('يتطلب الشيك حسابًا بنكيًا نشطًا', 422);
      const bankName = incoming ? body.bankName?.trim() || null : account.bankName || account.nameAr;
      const scope = incoming ? bankName : account.id;
      const key = JSON.stringify([agencyId, chequeType, scope, number]);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`);
      const [duplicate] = await tx.select({id: cheques.id}).from(cheques).where(and(
        eq(cheques.agencyId, agencyId), eq(cheques.type, chequeType),
        sql`trim(${cheques.chequeNumber}) = ${number}`,
        !incoming ? eq(cheques.bankAccountId, account.id)
          : sql`coalesce(trim(${cheques.bankName}), '') = ${bankName ?? ''}`,
      )).limit(1);
      if (duplicate) throw new BusinessError('رقم الشيك مسجل بالفعل لهذا البنك والاتجاه', 409);
      if (chequeType === 'outgoing') {
        await moveFunds(tx, account, -body.amountHalalas, date, 'cheque', id, 'إصدار شيك ' + number);
      }

      const jeId = crypto.randomUUID();
      const relatedId = chequeVoucherId(id);
      const amount = body.amountHalalas;
      // Follow the voucher routes' lock order: book, voucher counter, journal counter, supplier.
      const year = Number(date.slice(0,4));
      const voucherNumbers: string[] = [];
      if (allocation) {
        for (let i = 0; i < allocation.length; i++) {
          voucherNumbers.push(await getNextReceiptNumber(agencyId, year, tx));
        }
      } else {
        voucherNumbers.push(await getNextPaymentVoucherNumber(agencyId, year, tx));
      }
      const entryNumber = await getNextJournalNumber(agencyId, year, tx);
      const party = await createChequeVoucher(tx, { voucherNumbers, agencyId, id: relatedId, date, amountHalalas: amount,
        journalEntryId: jeId, createdBy: uid, method: 'check' }, number, allocation, body.supplierId, body.supplierAdvance === true);
      await tx.insert(cheques).values({
        id, agencyId, relatedId, chequeNumber: number, bankAccountId: account.id, bankName,
        amountHalalas: amount, type: chequeType, status: 'pending', issueDate: date,
        dueDate: body.dueDate ?? null, payerName: incoming ? party : null,
        payeeName: incoming ? null : party, notes: body.notes ?? null,
      });
      await tx.insert(journalEntries).values({
        id: jeId, agencyId, entryNumber, date, source: 'cheque', sourceId: id, isPosted: true,
        descriptionAr: (incoming ? 'استلام شيك ' : 'إصدار شيك ') + number + ' - ' + party,
        descriptionEn: (incoming ? 'Cheque received ' : 'Cheque issued ') + number,
        totalDebitHalalas: amount, totalCreditHalalas: amount, createdBy: uid,
      });
      const accounts = incoming ? [GL.chequesReceivable, GL.receivable] : [GL.payableSupplier, GL.bank];
      await tx.insert(journalLines).values(accounts.map((ac,i) => ({
        id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: ac.code, accountNameAr: ac.ar,
        accountNameEn: ac.en, debitHalalas: i === 0 ? amount : 0, creditHalalas: i === 1 ? amount : 0, sortOrder: i+1,
      })));
    });

    return NextResponse.json({ success: true, id });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'create_cheque_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
