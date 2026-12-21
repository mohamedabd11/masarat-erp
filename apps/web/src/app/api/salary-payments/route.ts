import { treasuryAccount, moveFunds } from '@/lib/treasury';
import { NextResponse } from 'next/server';
import { eq, and, desc, count } from 'drizzle-orm';
import { db } from '@/lib/db';
import { salaryPayments, employees, journalEntries, journalLines, payslips } from '@/lib/schema';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ADMIN_ONLY } from '@/lib/api-auth';
import { requireFeature } from '@/lib/feature-access';
import { getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';
import { GL } from '@/lib/gl-accounts';
import { dateInTimeZone, isYearMonth, payrollPostingDate } from '@/lib/hr-validation';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE     = 200;

const METHOD_ACCOUNT: Record<string, { code: string; ar: string; en: string }> = {
  cash:          GL.cash,
  bank_transfer: GL.bank,
  card:          GL.posCard,
};

// Paying a salary settles the previously-accrued liability (2310 Salaries Payable),
// it does NOT recognise a new expense. The expense is booked once, at payslip time.
const AC_SALARIES_PAYABLE = GL.salariesPayable;

export async function GET(request: Request) {
  try {
    const { agencyId } = await verifyAuth(request);
    await requireFeature(agencyId, 'payroll', db);
    const url        = new URL(request.url);
    const employeeId = url.searchParams.get('employeeId') ?? undefined;
    const month      = url.searchParams.get('month')      ?? undefined;
    if (month && !isYearMonth(month)) return NextResponse.json({ error: 'الشهر غير صالح' }, { status: 400 });
    const page     = Math.max(1, parseInt(url.searchParams.get('page')  ?? '1', 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(url.searchParams.get('limit') ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE));
    const offset   = (page - 1) * pageSize;

    const conditions = [eq(salaryPayments.agencyId, agencyId)];
    if (employeeId) conditions.push(eq(salaryPayments.employeeId, employeeId));
    if (month) conditions.push(eq(salaryPayments.month, month));

    const [{ total }] = await db.select({ total: count(salaryPayments.id) })
      .from(salaryPayments).where(and(...conditions));

    const rows = await db
      .select()
      .from(salaryPayments)
      .where(and(...conditions))
      .orderBy(desc(salaryPayments.createdAt))
      .limit(pageSize)
      .offset(offset);
    return NextResponse.json({
      salaryPayments: rows,
      pagination: { page, pageSize, total: Number(total), totalPages: Math.ceil(Number(total) / pageSize) },
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ADMIN_ONLY]);
    await requireFeature(agencyId, 'payroll', db);
    const body = await request.json() as {
      employeeId:    string;
      amountHalalas: number;
      month:         string;            // YYYY-MM
      paymentMethod?: string;
      bankAccountId?: string;
      notes?:        string;
    };

    const { employeeId, amountHalalas, month } = body;
    if (!employeeId || !month) {
      return NextResponse.json({ error: 'employeeId و month مطلوبان' }, { status: 400 });
    }
    if (!Number.isSafeInteger(amountHalalas) || amountHalalas <= 0) {
      return NextResponse.json({ error: 'مبلغ الراتب غير صالح' }, { status: 400 });
    }
    if (!isYearMonth(month)) {
      return NextResponse.json({ error: 'صيغة الشهر يجب أن تكون YYYY-MM' }, { status: 400 });
    }
    const today = dateInTimeZone();
    if (!payrollPostingDate(month, today)) {
      return NextResponse.json({ error: 'لا يمكن صرف راتب لشهر مستقبلي' }, { status: 422 });
    }
    const paymentMethod = body.paymentMethod ?? 'bank_transfer';
    if (typeof paymentMethod !== 'string' || !Object.prototype.hasOwnProperty.call(METHOD_ACCOUNT, paymentMethod)) {
      return NextResponse.json({ error: 'طريقة صرف الراتب غير صالحة' }, { status: 400 });
    }

    const result = await db.transaction(async (tx) => {
      // Verify employee belongs to this agency
      const [employee] = await tx
        .select({ id: employees.id, nameAr: employees.nameAr, endDate: employees.endDate })
        .from(employees)
        .where(and(eq(employees.id, employeeId), eq(employees.agencyId, agencyId))).for('update');
      if (!employee) throw new BusinessError('الموظف غير موجود', 404);

      // Warn: terminated employee
      if (employee.endDate) {
        const termDate  = new Date(employee.endDate);
        const [yr, mo]  = month.split('-').map(Number) as [number, number];
        const monthDate = new Date(yr, mo - 1, 1);
        if (termDate < monthDate) {
          throw new BusinessError(`الموظف "${employee.nameAr}" أنهى خدمته في ${employee.endDate} — لا يمكن صرف راتب لهذا الشهر`, 400);
        }
      }

      // Prevent duplicate salary for same employee + month
      const [existing] = await tx
        .select({ id: salaryPayments.id })
        .from(salaryPayments)
        .where(and(eq(salaryPayments.employeeId, employeeId), eq(salaryPayments.month, month), eq(salaryPayments.agencyId, agencyId)))
        .limit(1);
      if (existing) throw new BusinessError(`تم صرف راتب ${month} للموظف "${employee.nameAr}" مسبقاً`, 409);

      // Reconcile against the payslip: a disbursement settles the net accrued by the
      // payslip (Cr 2310). If a payslip exists for this employee+month, the paid
      // amount MUST equal its net — otherwise Salaries Payable would not clear.
      const [slip] = await tx
        .select({ netHalalas: payslips.netHalalas })
        .from(payslips)
        .where(and(eq(payslips.employeeId, employeeId), eq(payslips.month, month), eq(payslips.agencyId, agencyId)))
        .limit(1);
      if (!slip) {
        throw new BusinessError(`يجب إنشاء واعتماد قسيمة راتب ${month} قبل الصرف`, 422);
      }
      if (slip.netHalalas !== amountHalalas) {
        throw new BusinessError(
          `مبلغ الصرف (${(amountHalalas / 100).toFixed(2)}) لا يطابق صافي قسيمة الراتب (${(slip.netHalalas / 100).toFixed(2)}) لشهر ${month}`,
          422,
        );
      }

      const year = Number(today.slice(0, 4));

      await assertPeriodOpen(agencyId, today, tx);

      const jeId   = crypto.randomUUID();
      const payId  = crypto.randomUUID();
      const book = await treasuryAccount(tx, agencyId, paymentMethod, body.bankAccountId);
      await moveFunds(tx, book, -amountHalalas, today, 'salary_payment', payId, 'صرف راتب ' + month);
      const jeNum  = await getNextJournalNumber(agencyId, year, tx);
      const cashAc = METHOD_ACCOUNT[paymentMethod]!;

      await tx.insert(salaryPayments).values({
        id:            payId,
        agencyId,
        employeeId,
        amountHalalas,
        month,
        paymentMethod,
        notes:         body.notes ?? null,
        journalEntryId: jeId,
      });

      await tx.insert(journalEntries).values({
        id:                  jeId,
        agencyId,
        entryNumber:         jeNum,
        date:                today,
        descriptionAr:       `راتب ${employee.nameAr} — ${month}`,
        descriptionEn:       `Salary ${employee.nameAr} — ${month}`,
        source:              'manual',
        sourceId:            payId,
        isPosted:            true,
        totalDebitHalalas:   amountHalalas,
        totalCreditHalalas:  amountHalalas,
        createdBy:           uid,
      });

      // Salary disbursement settles the accrued liability (no new expense here):
      //   Dr 2310 Salaries Payable   (clears the accrual booked by the payslip)
      //      Cr Bank / Cash          (cash outflow)
      await tx.insert(journalLines).values([
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: AC_SALARIES_PAYABLE.code, accountNameAr: AC_SALARIES_PAYABLE.ar, accountNameEn: AC_SALARIES_PAYABLE.en, debitHalalas: amountHalalas, creditHalalas: 0,             sortOrder: 1 },
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: cashAc.code,               accountNameAr: cashAc.ar,               accountNameEn: cashAc.en,               debitHalalas: 0,             creditHalalas: amountHalalas, sortOrder: 2 },
      ]);

      await tx.update(payslips)
        .set({ salaryPaymentId: payId, paymentDate: today, paymentMethod })
        .where(and(eq(payslips.employeeId, employeeId), eq(payslips.month, month), eq(payslips.agencyId, agencyId)));

      return { id: payId };
    });

    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof ApiAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err instanceof BusinessError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    if (err && typeof err === 'object' && 'code' in err && (err as { code: string }).code === '23505') {
      return NextResponse.json({ error: 'تم صرف راتب هذا الشهر مسبقاً' }, { status: 409 });
    }
    console.error(JSON.stringify({ event: 'salary_payment_failed', error: String(err) }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
