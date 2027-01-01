
import { todayIsoDate } from '@/lib/report-dates';
import { readBuyerAddress } from '@/lib/buyer-address';
import { directInvoiceVat } from '@/lib/direct-invoice-vat';
import { checkCustomerCredit } from '@/lib/customer-credit';
import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { auditLog, agencies, invoices, journalEntries, journalLines } from '@/lib/schema';
import { buildZatcaInvoiceRecord, submitInvoiceToZatca } from '@/lib/zatca-einvoice';
import { verifyAuth, assertRole, ApiAuthError, BusinessError, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { checkRateLimit, getClientIp, rateLimitHeaders } from '@/lib/rate-limit';
import { acknowledge, deliveryUser } from '@/lib/posting-delivery';
import { postOnce } from '@/lib/post-once';
import { getNextInvoiceNumber, getNextJournalNumber } from '@/lib/invoice-counter';
import { assertPeriodOpen } from '@/lib/period-lock';

const AC = {
  receivable: { code: '1120', ar: 'ذمم مدينة - عملاء',           en: 'Accounts Receivable' },
  revenue:    { code: '4100', ar: 'إيراد خدمات السفر',            en: 'Revenue - Travel Services' },
  vatPayable: { code: '2200', ar: 'ضريبة القيمة المضافة مستحقة', en: 'VAT Payable' },
};

interface DirectInvoiceLine {
  serviceType:      string;
  descriptionAr:    string;
  descriptionEn?:   string;
  quantity:         number;
  unitPriceHalalas: number;  // excl. VAT
  unitDiscountHalalas?: number;
}

interface CreateDirectInvoiceBody {
  expectedVat?:  { isVatRegistered: boolean; vatRate: number };
  buyerNameAr:   string;
  buyerNameEn?:  string;
  buyerPhone?:   string;
  buyerVatNumber?: string;
  buyerAddress?: unknown;
  customerId?:   string;
  lines:         DirectInvoiceLine[];
  dueDate?:      string;
  notes?:        string;
  idempotencyKey?: string;
}

class VatSettingsChanged extends BusinessError {
  constructor() { super('تغيّرت إعدادات الضريبة. راجع الإجمالي الجديد ثم أكّد الإصدار.', 409); }
}

export async function POST(request: Request) {
  try {
    const { uid, agencyId, role } = await verifyAuth(request);
    assertRole(role, [...ROLES_ACCOUNTANT_UP]);
    const ack = await acknowledge(request, agencyId, uid, 'directInvoice');
    if (ack) return ack;

    const rl = await checkRateLimit(`${agencyId}:${getClientIp(request)}`, 'financial');
    if (!rl.success) {
      return NextResponse.json(
        { error: 'تجاوزت الحد المسموح به من الطلبات. حاول مرة أخرى بعد دقيقة.' },
        { status: 429, headers: rateLimitHeaders(rl) },
      );
    }

    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      return NextResponse.json({ error: 'جسم الطلب يجب أن يكون JSON صالحاً' }, { status: 400 });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'بيانات الفاتورة غير صالحة' }, { status: 400 });
    }
    const body = parsed as CreateDirectInvoiceBody;

    if (typeof body.buyerNameAr !== 'string' || !body.buyerNameAr.trim()) {
      return NextResponse.json({ error: 'اسم العميل مطلوب' }, { status: 400 });
    }
    if (!Array.isArray(body.lines) || !body.lines.length) {
      return NextResponse.json({ error: 'يجب إضافة بند واحد على الأقل' }, { status: 400 });
    }
    for (const line of body.lines) {
      if (typeof line?.descriptionAr !== 'string' || !line.descriptionAr.trim()) {
        return NextResponse.json({ error: 'وصف البند مطلوب لكل سطر' }, { status: 400 });
      }
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
        return NextResponse.json({ error: 'الكمية يجب أن تكون عدداً صحيحاً موجباً' }, { status: 400 });
      }
      if (!Number.isSafeInteger(line.unitPriceHalalas) || line.unitPriceHalalas < 0) {
        return NextResponse.json({ error: 'سعر البند غير صالح' }, { status: 400 });
      }
      if (line.unitDiscountHalalas !== undefined && (!Number.isSafeInteger(line.unitDiscountHalalas)
          || line.unitDiscountHalalas < 0 || line.unitDiscountHalalas > line.unitPriceHalalas)) {
        return NextResponse.json({ error: 'خصم الوحدة يجب أن يكون بين صفر وسعر الوحدة' }, { status: 400 });
      }
    }

    if (body.expectedVat !== undefined) {
      const snapshot = body.expectedVat;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)
          || Object.keys(snapshot).some(k => !['isVatRegistered', 'vatRate'].includes(k))
          || typeof snapshot.isVatRegistered !== 'boolean'
          || directInvoiceVat(0, snapshot.vatRate) === null) {
        throw new BusinessError('إعدادات الضريبة المعروضة غير صالحة', 400);
      }
    }

    // Preserve keyless clients. Only a caller-supplied key can link separate requests.
    const intent = { ...body, idempotencyKey: body.idempotencyKey ?? crypto.randomUUID() };
    const { result, replayed, delivery } = await postOnce(agencyId, 'directInvoice', intent, async tx => {
      // Check only fresh postings; completed requests replay their original result.
      // A shared row lock serializes issuance with settings updates.
      const [agency] = await tx.select().from(agencies).where(eq(agencies.id, agencyId)).for('share');
      if (!agency) throw new BusinessError('وكالة غير موجودة', 404);

      const isVatRegistered = agency.isVatRegistered ?? false;
      const vatRate         = agency.vatRate ?? 15;
      if (body.expectedVat && (body.expectedVat.isVatRegistered !== isVatRegistered
          || body.expectedVat.vatRate !== vatRate)) throw new VatSettingsChanged();
      const today           = todayIsoDate();

      const lines = body.lines.map(l => {
        const unitNet = l.unitPriceHalalas - (l.unitDiscountHalalas ?? 0);
        const lineNet = l.quantity * unitNet;
        if (!Number.isSafeInteger(lineNet)) throw new BusinessError('مبلغ البند يتجاوز النطاق الآمن', 400);
        const lineVat = directInvoiceVat(lineNet, isVatRegistered ? vatRate : 0);
        if (lineVat === null) throw new BusinessError('معدل ضريبة المنشأة غير صالح', 422);
        return { ...l, unitNet, lineNet, lineVat };
      });
      const subtotalHalalas = lines.reduce((s, l) => s + l.lineNet, 0);
      const vatHalalas = lines.reduce((s, l) => s + l.lineVat, 0);
      const totalHalalas = subtotalHalalas + vatHalalas;

      if (!Number.isSafeInteger(totalHalalas) || totalHalalas <= 0) {
        throw new BusinessError('إجمالي الفاتورة يجب أن يكون أكبر من صفر وضمن النطاق الآمن', 400);
      }

      const now  = new Date();
      const year = Number(todayIsoDate(now).slice(0, 4));
      await assertPeriodOpen(agencyId, today, tx);

      const customer = body.customerId != null
        ? await checkCustomerCredit(tx, agencyId, body.customerId, totalHalalas) : null;
      const enteredVat = typeof body.buyerVatNumber === 'string' ? body.buyerVatNumber.trim() : '';
      if (body.buyerVatNumber !== undefined && !/^3\d{13}3$/.test(enteredVat)) {
        throw new BusinessError('الرقم الضريبي للمشتري يجب أن يتكوّن من 15 رقمًا ويبدأ وينتهي بـ3.', 422);
      }
      if (enteredVat && customer?.vatNumber && enteredVat !== customer.vatNumber) {
        throw new BusinessError('الرقم الضريبي لا يطابق العميل المرتبط.', 422);
      }
      const buyerVatNumber = enteredVat || customer?.vatNumber || null;
      const buyerAddress = readBuyerAddress(body.buyerAddress === undefined ? customer?.nationalAddress : body.buyerAddress);
      if ((enteredVat || body.buyerAddress !== undefined) && !buyerAddress) {
        throw new BusinessError('أدخل عنوان المشتري كاملًا، ورقم مبنى من 4 أرقام ورمزًا بريديًا من 5 أرقام.', 422);
      }
      const invoiceNumber = await getNextInvoiceNumber(
        agencyId, isVatRegistered ? 'taxInvoice' : 'commercialInvoice', year, tx,
      );
      const jeNumber = await getNextJournalNumber(agencyId, year, tx);
      const invId    = crypto.randomUUID();
      const jeId     = crypto.randomUUID();

      // Use the exact per-line amounts already included in the header.
      const items = lines.map(l => ({
        description:      l.descriptionAr,
        descriptionEn:    l.descriptionEn ?? null,
        quantity:         l.quantity,
        unitPriceHalalas: l.unitNet,
        ...(l.unitDiscountHalalas ? { unitDiscountHalalas: l.unitDiscountHalalas } : {}),
        ...(isVatRegistered && vatRate > 0 ? { vatCategory: 'S' as const, vatRateBps: vatRate * 100 } : {}),
        vatHalalas:       l.lineVat,
        totalHalalas:     l.lineNet + l.lineVat,
      }));

      // ZATCA e-invoice record — totals reconcile by construction here, so the
      // builder's validation guard cannot fire on this path.
      const zatcaRecord = isVatRegistered && agency.vatNumber
        ? buildZatcaInvoiceRecord({
            uuid:            crypto.randomUUID(),
            invoiceNumber,
            issueDateTime:   now,
            sellerNameAr:    agency.nameAr,
            sellerNameEn:    agency.nameEn,
            vatNumber:       agency.vatNumber,
            crNumber:        agency.crNumber,
            buyerName:       body.buyerNameAr.trim(),
            buyerVatNumber,
            buyerAddress,
            vatRatePercent:  vatRate,
            subtotalHalalas,
            vatHalalas,
            totalHalalas,
            items,
          })
        : null;

      await tx.insert(invoices).values({
        id:              invId,
        agencyId,
        invoiceNumber,
        type:            '388',
        customerId:      body.customerId      ?? null,
        sellerNameAr:    agency.nameAr,
        sellerNameEn:    agency.nameEn ?? null,
        sellerVatNumber: agency.vatNumber     ?? null,
        sellerCrNumber:  agency.crNumber      ?? null,
        sellerAddress:   agency.addressAr     ?? null,
        buyerNameAr:     body.buyerNameAr.trim(),
        buyerNameEn:     body.buyerNameEn     ?? null,
        buyerPhone:      body.buyerPhone      ?? null,
        buyerVatNumber,
        ...(buyerAddress ? { buyerAddress } : {}),
        subtotalHalalas,
        vatHalalas,
        totalHalalas,
        paidHalalas:     0,
        issueDate:       today,
        dueDate:         body.dueDate         ?? null,
        status:          'issued',
        isEInvoice:      isVatRegistered,
        items,
        notes:           body.notes?.trim()   ?? null,
        journalEntryId:  jeId,
        createdBy:       uid,
        zatcaUuid:       zatcaRecord?.uuid ?? crypto.randomUUID(),
        zatcaQr:         zatcaRecord?.qr ?? null,
      });

      // Journal entry — standard principal model
      // DR Receivable / CR Revenue / CR VAT Payable
      await tx.insert(journalEntries).values({
        id:                  jeId,
        agencyId,
        entryNumber:         jeNumber,
        date:                today,
        descriptionAr:       `فاتورة ${invoiceNumber} — ${body.buyerNameAr.trim()}`,
        source:              'invoice',
        sourceId:            invId,
        isPosted:            true,
        totalDebitHalalas:   totalHalalas,
        totalCreditHalalas:  totalHalalas,
        createdBy:           uid,
      });

      type JLine = {
        id: string; entryId: string; agencyId: string;
        accountCode: string; accountNameAr: string; accountNameEn: string;
        debitHalalas: number; creditHalalas: number; sortOrder: number;
      };
      const jLines: JLine[] = [
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: AC.receivable.code, accountNameAr: AC.receivable.ar, accountNameEn: AC.receivable.en, debitHalalas: totalHalalas,    creditHalalas: 0,               sortOrder: 1 },
        { id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: AC.revenue.code,    accountNameAr: AC.revenue.ar,    accountNameEn: AC.revenue.en,    debitHalalas: 0,               creditHalalas: subtotalHalalas, sortOrder: 2 },
      ];
      if (vatHalalas > 0) {
        jLines.push({ id: crypto.randomUUID(), entryId: jeId, agencyId, accountCode: AC.vatPayable.code, accountNameAr: AC.vatPayable.ar, accountNameEn: AC.vatPayable.en, debitHalalas: 0, creditHalalas: vatHalalas, sortOrder: 3 });
      }
      await tx.insert(journalLines).values(jLines);

      await tx.insert(auditLog).values({
        id: crypto.randomUUID(), agencyId, userId: uid, action: 'create', resource: 'invoice',
        resourceId: invId, after: { invoiceNumber, totalHalalas },
      });

      return { id: invId, invoiceNumber };
    }, deliveryUser(request, uid));

    // Phase 2 clearance/reporting — internally gated on production onboarding
    // and never throws; failures are recorded on the invoice for retry.
    const zatca = replayed ? { status: 'skipped' } : await submitInvoiceToZatca(agencyId, result.id);

    return NextResponse.json({ success: true, ...delivery, ...result, zatcaStatus: zatca.status });
  } catch (err) {
    if (err instanceof VatSettingsChanged) return NextResponse.json({ error: err.message, code: 'VAT_SETTINGS_CHANGED' }, { status: 409 });
    if (err instanceof ApiAuthError)  return NextResponse.json({ error: err.message }, { status: err.status });
    if (err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    const errMsg = err instanceof Error ? err.message : String(err);
    const causeMsg = err instanceof Error && (err as Error & { cause?: unknown }).cause instanceof Error
      ? (err as Error & { cause?: Error }).cause!.message
      : undefined;
    console.error(JSON.stringify({ event: 'direct_invoice_create_failed', error: errMsg, cause: causeMsg, stack: err instanceof Error ? err.stack?.slice(0, 500) : undefined }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
