'use client';

import { useLocale } from 'next-intl';
import { cn, formatCurrency, formatDate } from '@/lib/utils';
import { Printer, Download } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { AgencyLogo } from '@/components/ui/AgencyLogo';
import { invoiceDocumentLabel, vatCategoryLabel } from '@/lib/invoice-presentation';

// ─── Types ────────────────────────────────────────────────────────────────────

interface InvoiceLine {
  id: string;
  nameAr: string;
  nameEn: string;
  quantity: number;
  unitCode: string;
  unitPriceExclVatHalalas: number;
  totalExclVatHalalas: number;
  vatRate: number;
  vatAmountHalalas: number;
  totalInclVatHalalas: number;
  vatCategory?: string;
}

interface PrintableInvoiceData {
  invoiceNumber: string;
  uuid: string;
  issueDate: Date;
  dueDate?: Date;
  invoiceTypeCode: '380' | '388' | '381' | '383';
  currency: 'SAR';
  seller: {
    nameAr: string;
    nameEn: string;
    vatNumber: string;
    crNumber: string;
    isVatRegistered?: boolean;
    logoUrl?: string;
    address: {
      streetName: string;
      buildingNumber: string;
      district: string;
      city: string;
      postalCode: string;
    };
    phone?: string;
    email?: string;
  };
  buyer: {
    nameAr: string;
    nameEn?: string;
    vatNumber?: string;
    phone?: string;
    address?: { buildingNumber?: string; streetName?: string; district?: string; city?: string; postalCode?: string; countryCode?: string };
  };
  lines: InvoiceLine[];
  totals: {
    subtotalExclVatHalalas: number;
    totalVatHalalas: number;
    grandTotalHalalas: number;
  };
  settlement?: {paidHalalas:number;creditedHalalas:number;remainingHalalas:number;refundableCreditHalalas:number;refundedHalalas?:number;asOf:string};
  originalInvoiceNumber?: string;
  adjustmentReason?: string;
  qrCodeData?: string;
  digitalSignature?: string;
  zatcaStatus?: string;
  notes?: string;
}

interface PrintableInvoiceProps {
  invoice: PrintableInvoiceData;
  onClose?: () => void;
}

// ─── Helper: stacked info field ───────────────────────────────────────────────

function InfoField({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <p className="text-[11px] text-slate-500 leading-none mb-0.5">{label}</p>
      <p className={cn('text-sm font-semibold text-slate-900', mono && 'font-mono text-xs')}>{value}</p>
    </div>
  );
}

// Encode text as CSS string escapes; document references remain text inside page margin boxes.
function printCssText(value: string): string {
  return '"' + Array.from(value, char => '\\' + char.codePointAt(0)!.toString(16) + ' ').join('') + '"';
}

// ─── Component ────────────────────────────────────────────────────────────────

export function PrintableInvoice({ invoice, onClose }: PrintableInvoiceProps) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const ltrStart = String.fromCodePoint(0x2066), ltrEnd = String.fromCodePoint(0x2069);
  const isVatRegistered = invoice.seller.isVatRegistered === true;
  const isBuyerBusiness = isVatRegistered && !!(invoice.buyer.vatNumber?.trim());
  const typeLabel = invoiceDocumentLabel(invoice.invoiceTypeCode, isVatRegistered, isBuyerBusiness);
  const documentLabel = isAr ? typeLabel.ar : typeLabel.en;
  const sellerName = isAr
    ? (invoice.seller.nameAr || invoice.seller.nameEn)
    : (invoice.seller.nameEn || invoice.seller.nameAr);
  const buyerName = isAr
    ? (invoice.buyer.nameAr || invoice.buyer.nameEn || '—')
    : (invoice.buyer.nameEn || invoice.buyer.nameAr || '—');

  const sellerAddress = [
    invoice.seller.address.streetName,
    invoice.seller.address.buildingNumber,
    invoice.seller.address.district,
    invoice.seller.address.city,
    invoice.seller.address.postalCode,
  ].filter(Boolean).join(isAr ? '، ' : ', ');

  function handlePrint() { window.print(); }

  const originalTotal = (invoice.settlement?.creditedHalalas ?? 0) > 0 || (invoice.settlement?.refundedHalalas ?? 0) > 0;
  const totalTitle = invoice.invoiceTypeCode === '381' ? (isAr ? 'إجمالي الإشعار الدائن' : 'Credit note total')
    : invoice.invoiceTypeCode === '383' ? (isAr ? 'إجمالي الإشعار المدين' : 'Debit note total')
    : originalTotal ? (isAr ? 'إجمالي المستند الأصلي' : 'Original document total') : (isAr ? 'إجمالي الفاتورة' : 'Invoice total');

  const finalStart = Math.max(0, invoice.lines.length - 3);
  const renderLineRows = (lines: PrintableInvoiceData['lines'], offset = 0) => lines.map((line, idx) => (
                  <tr key={line.id} className={(idx + offset) % 2 === 0 ? 'bg-white' : 'bg-slate-50/60'}>
                    <td className="pe-3 ps-4 py-3">
                      <p className="font-medium text-slate-900">
                        {isAr ? (line.nameAr || line.nameEn) : (line.nameEn || line.nameAr)}
                      </p>
                    </td>
                    <td data-label={isAr ? "الكمية" : "Quantity"} className="px-3 py-3 text-center text-slate-600 text-xs">
                      {line.quantity}
                    </td>
                    <td data-label={isAr ? "سعر الوحدة" : "Unit price"} className="px-3 py-3 text-end text-slate-700 tabular-nums">
                      {formatCurrency(line.unitPriceExclVatHalalas, fmtLocale)}
                    </td>
                    {isVatRegistered && (
                      <td data-label={isAr ? "نسبة الضريبة" : "VAT rate"} className="px-3 py-3 text-center">
                        {line.vatRate === 0 ? (
                          <span className="text-[10px] bg-slate-100 text-slate-500 px-2 py-0.5 rounded font-medium">
                            {vatCategoryLabel(line.vatCategory, isAr)}
                          </span>
                        ) : (
                          <span className="text-slate-700 font-semibold">{(line.vatRate * 100).toFixed(0)}%</span>
                        )}
                      </td>
                    )}
                    {isVatRegistered && (
                      <td data-label={isAr ? "مبلغ الضريبة" : "VAT amount"} className="px-3 py-3 text-end text-slate-600 tabular-nums">
                        {formatCurrency(line.vatAmountHalalas, fmtLocale)}
                      </td>
                    )}
                    <td data-label={isAr ? "الإجمالي" : "Total"} className="px-3 pe-4 py-3 text-end font-bold text-slate-900 tabular-nums">
                      {formatCurrency(
                        isVatRegistered ? line.totalInclVatHalalas : line.totalExclVatHalalas,
                        fmtLocale
                      )}
                    </td>
                  </tr>
                ));

  return (
    <>
      {/* ── Action bar (screen only) ── */}
      <div className="invoice-actions print:hidden flex flex-wrap items-center justify-between gap-3 mb-4 p-3 sm:p-4 bg-white border-b border-surface-border sticky top-0 z-10">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {onClose && (
            <Button variant="ghost" size="sm" onClick={onClose}>
              {isAr ? 'إغلاق' : 'Close'}
            </Button>
          )}
          <bdi dir="ltr" className="text-sm font-mono font-medium text-slate-700 break-all">{invoice.invoiceNumber}</bdi>
        </div>
        <div className="invoice-action-buttons flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={handlePrint}>
            <Download size={15} />
            {isAr ? 'حفظ PDF' : 'Save PDF'}
          </Button>
          <Button size="sm" onClick={handlePrint}>
            <Printer size={15} />
            {isAr ? 'طباعة' : 'Print'}
          </Button>
        </div>
      </div>

      {/* ── Invoice document ── */}
      <div
        id="printable-invoice"
        dir={isAr ? 'rtl' : 'ltr'}
        className="bg-white mx-auto shadow-lg print:shadow-none w-full min-w-0 max-w-3xl print:text-sm"
        style={{ fontFamily: isAr ? "'Tajawal', 'Arial', sans-serif" : "'Inter', 'Arial', sans-serif" }}
      >

        {/* ══ HEADER BAND ══════════════════════════════════════════════════════ */}
        <div className="invoice-header bg-brand-600 px-4 sm:px-8 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          {/* Invoice title (RIGHT in RTL) */}
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight break-words">{documentLabel}</h1>
          </div>
          {/* Agency logo + name (LEFT in RTL) */}
          <div className="invoice-brand flex min-w-0 w-full sm:w-auto items-center justify-between sm:justify-end gap-3">
            <div className="min-w-0 text-start sm:text-end">
              <p className="text-white font-bold text-base sm:text-lg leading-tight break-words">{sellerName}</p>
            </div>
            <AgencyLogo logoUrl={invoice.seller.logoUrl} name={sellerName} inverse />
          </div>
        </div>

        {/* ══ INVOICE NUMBER STRIP ═════════════════════════════════════════════ */}
        <div className="invoice-reference bg-brand-50 border-b border-brand-100 px-4 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[10px] text-brand-500 uppercase tracking-widest font-semibold">
            {documentLabel}
          </p>
          <p className="font-mono font-bold text-brand-700 text-base"><bdi dir="ltr">{invoice.invoiceNumber}</bdi></p>
        </div>

        <div className="invoice-body px-4 sm:px-8 py-4 sm:py-6 space-y-4 sm:space-y-6">

          {/* ══ META INFO + QR ═══════════════════════════════════════════════════ */}
          <div className="invoice-meta grid grid-cols-1 sm:grid-cols-2 gap-4">

            {/* Info fields — stacked label-above-value (fixes date alignment bug) */}
            <div className="grid grid-cols-2 gap-x-4 gap-y-3 min-w-0">
              <InfoField label={isAr ? 'تاريخ الإصدار' : 'Issue Date'} value={formatDate(invoice.issueDate, fmtLocale)} />
              <InfoField label={isAr ? 'العملة' : 'Currency'} value={isAr ? 'ريال سعودي' : 'Saudi riyal'} />
              {invoice.dueDate && (
                <InfoField label={isAr ? 'تاريخ الاستحقاق' : 'Due Date'} value={formatDate(invoice.dueDate, fmtLocale)} />
              )}
            </div>

            {/* QR code (VAT) or contact summary (non-VAT) */}
            {isVatRegistered && invoice.qrCodeData ? (
              <div className="flex flex-col items-center justify-center border-2 border-dashed border-slate-200 rounded-xl p-4 bg-slate-50">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={invoice.qrCodeData} width={120} height={120} alt={isAr ? 'رمز التحقق الضريبي' : 'Tax verification QR code'} style={{ display: 'block' }} />
              </div>
            ) : (
              <div className="rounded-xl border border-brand-100 bg-brand-50 p-4 space-y-2">
                <p className="text-[10px] font-bold text-brand-600 uppercase tracking-widest">{isAr ? 'بيانات التواصل' : 'Contact details'}</p>
                {sellerAddress && <p className="text-xs text-slate-600 leading-relaxed">{sellerAddress}</p>}
                {invoice.seller.phone && <p className="text-xs text-slate-600"><bdi dir="ltr">{invoice.seller.phone}</bdi></p>}
                {invoice.seller.email && <p className="text-xs text-slate-500 break-all"><bdi dir="ltr">{invoice.seller.email}</bdi></p>}
                {invoice.seller.crNumber && (
                  <p className="text-[10px] text-slate-500">
                    {isAr ? 'السجل التجاري:' : 'CR number:'} <span className="font-mono font-semibold">{invoice.seller.crNumber}</span>
                  </p>
                )}
              </div>
            )}
          </div>

          {(invoice.originalInvoiceNumber || invoice.adjustmentReason) && <div className="rounded-lg border border-slate-200 p-3 text-sm space-y-1" data-testid="invoice-adjustment-reference">
            {invoice.originalInvoiceNumber && <p>{isAr ? 'الفاتورة الأصلية: ' : 'Original invoice: '}<bdi dir="ltr" className="font-semibold">{invoice.originalInvoiceNumber}</bdi></p>}
            {invoice.adjustmentReason && <p>{isAr ? 'سبب الإصدار: ' : 'Reason: '}{invoice.adjustmentReason}</p>}
          </div>}
          {/* ══ PARTIES ══════════════════════════════════════════════════════════ */}
          <div className="invoice-parties grid grid-cols-1 sm:grid-cols-2 gap-4">

            {/* Seller */}
            <div className="rounded-xl border border-brand-200 overflow-hidden">
              <div className="bg-brand-600 px-4 py-2">
                <p className="text-[10px] font-bold text-brand-100 uppercase tracking-widest">
                  {isAr ? 'بيانات المورد' : 'Seller details'}
                </p>
              </div>
              <div className="p-4 space-y-2 text-xs">
                <div>
                  <p className="font-bold text-slate-900 text-sm">{sellerName}</p>
                </div>
                {sellerAddress && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'العنوان' : 'Address'}</p>
                    <p className="text-slate-700">{sellerAddress}</p>
                  </div>
                )}
                {isVatRegistered && invoice.seller.vatNumber && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'الرقم الضريبي' : 'VAT number'}</p>
                    <p className="font-mono font-semibold text-slate-900">{invoice.seller.vatNumber}</p>
                  </div>
                )}
                {invoice.seller.crNumber && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'السجل التجاري' : 'CR number'}</p>
                    <p className="font-mono font-semibold text-slate-900">{invoice.seller.crNumber}</p>
                  </div>
                )}
                {invoice.seller.phone && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'الهاتف' : 'Phone'}</p>
                    <p className="text-slate-700"><bdi dir="ltr">{invoice.seller.phone}</bdi></p>
                  </div>
                )}
                {invoice.seller.email && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'البريد الإلكتروني' : 'Email'}</p>
                    <p className="text-slate-700 break-all"><bdi dir="ltr">{invoice.seller.email}</bdi></p>
                  </div>
                )}
              </div>
            </div>

            {/* Buyer */}
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-700 px-4 py-2">
                <p className="text-[10px] font-bold text-slate-200 uppercase tracking-widest">
                  {isAr ? 'بيانات العميل' : 'Buyer details'}
                </p>
              </div>
              <div className="p-4 space-y-2 text-xs">
                <div>
                  <p className="font-bold text-slate-900 text-sm">{buyerName}</p>
                </div>
                {invoice.buyer.phone && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'الهاتف' : 'Phone'}</p>
                    <p className="text-slate-700"><bdi dir="ltr">{invoice.buyer.phone}</bdi></p>
                  </div>
                )}
                {invoice.buyer.vatNumber && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'الرقم الضريبي' : 'VAT number'}</p>
                    <p className="font-mono font-semibold text-slate-900">{invoice.buyer.vatNumber}</p>
                  </div>
                )}
                {invoice.buyer.address?.city && (
                  <div>
                    <p className="text-slate-500 text-[10px]">{isAr ? 'العنوان' : 'Address'}</p>
                    <p className="text-slate-700">{[invoice.buyer.address.buildingNumber, invoice.buyer.address.streetName, invoice.buyer.address.district, invoice.buyer.address.city, invoice.buyer.address.postalCode].filter(Boolean).join('، ')}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="invoice-lines rounded-xl border border-slate-200 overflow-hidden print:overflow-visible">
            <table className="w-full text-sm" dir={isAr ? 'rtl' : 'ltr'}>
              <thead>
                <tr className="bg-slate-700 text-white">
                  <th className="text-start pe-3 ps-4 py-3 font-semibold text-xs uppercase tracking-wide rounded-se-none">
                    {isAr ? 'تفاصيل السلع أو الخدمات' : 'Goods or services'}
                  </th>
                  <th className="text-center px-3 py-3 font-semibold text-xs uppercase tracking-wide">
                    {isAr ? 'الكمية' : 'Quantity'}
                  </th>
                  <th className="text-end px-3 py-3 font-semibold text-xs uppercase tracking-wide">
                    {isAr ? 'سعر الوحدة' : 'Unit price'}
                  </th>
                  {isVatRegistered && (
                    <th className="text-center px-3 py-3 font-semibold text-xs uppercase tracking-wide">
                      {isAr ? 'نسبة الضريبة' : 'VAT rate'}
                    </th>
                  )}
                  {isVatRegistered && (
                    <th className="text-end px-3 py-3 font-semibold text-xs uppercase tracking-wide">
                      {isAr ? 'مبلغ الضريبة' : 'VAT amount'}
                    </th>
                  )}
                  <th className="text-end px-3 pe-4 py-3 font-semibold text-xs uppercase tracking-wide">
                    {isAr ? 'الإجمالي' : 'Total'}
                  </th>
                </tr>
              </thead>
              {finalStart > 0 && <tbody className="divide-y divide-slate-100">
                {renderLineRows(invoice.lines.slice(0, finalStart))}
              </tbody>}
              <tbody className="invoice-final-section divide-y divide-slate-100">
                {renderLineRows(invoice.lines.slice(finalStart), finalStart)}
                <tr className="invoice-final-totals"><td colSpan={isVatRegistered ? 6 : 4}><div className="space-y-4">
          {/* ══ TOTALS ═══════════════════════════════════════════════════════════ */}
          <div className="invoice-totals flex justify-end">
            <div className="w-full sm:w-80 min-w-0">
              {isVatRegistered && (
                <div className="border border-slate-200 rounded-xl overflow-hidden mb-2">
                  <div className="divide-y divide-slate-100">
                    <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                      <span className="text-slate-500 text-xs">{isAr ? 'المجموع قبل الضريبة' : 'Subtotal excluding VAT'}</span>
                      <span className="font-medium text-slate-700 tabular-nums">
                        {formatCurrency(invoice.totals.subtotalExclVatHalalas, fmtLocale)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center px-4 py-2.5 text-sm">
                      <span className="text-slate-500 text-xs">{isAr ? 'ضريبة القيمة المضافة' : 'VAT'}</span>
                      <span className="font-medium text-slate-700 tabular-nums">
                        {formatCurrency(invoice.totals.totalVatHalalas, fmtLocale)}
                      </span>
                    </div>
                  </div>
                </div>
              )}
              <div className={cn(
                'flex flex-col gap-2 px-5 py-4 rounded-xl text-white font-bold',
                isVatRegistered ? 'bg-brand-600' : 'bg-slate-800'
              )}>
                <p className="text-xs opacity-80">
                  {totalTitle}{isVatRegistered ? (isAr ? ' شامل الضريبة' : ' including VAT') : ''}
                </p>
                <p className="text-xl tabular-nums font-black self-end whitespace-nowrap">
                  {formatCurrency(invoice.totals.grandTotalHalalas, fmtLocale)}
                </p>
              </div>
              {invoice.settlement && <div className="invoice-settlement mt-2 rounded-xl border border-slate-200 p-3 text-xs space-y-2" data-testid="invoice-settlement">
                {invoice.invoiceTypeCode === '381' ? <p className="font-semibold">{isAr ? 'إشعار دائن — لا يمثل مطالبة تحصيل' : 'Credit note — not a collection demand'}</p> : <>
                  {[
                    [isAr ? (invoice.settlement.refundedHalalas || invoice.settlement.creditedHalalas ? 'صافي المدفوع' : 'المدفوع') : (invoice.settlement.refundedHalalas || invoice.settlement.creditedHalalas ? 'Net paid' : 'Paid'), invoice.settlement.paidHalalas],
                    [isAr ? 'المتبقي' : 'Remaining', invoice.settlement.remainingHalalas],
                    ...(invoice.settlement.creditedHalalas > 0 ? [[isAr ? 'تخفيض بإشعار دائن' : 'Credit note reduction', invoice.settlement.creditedHalalas]] : []),
                    ...(invoice.settlement.refundableCreditHalalas > 0 ? [[isAr ? 'رصيد قابل للاسترداد' : 'Refundable credit', invoice.settlement.refundableCreditHalalas]] : []),
                    ...((invoice.settlement.refundedHalalas ?? 0) > 0 ? [[isAr ? 'المبلغ المسترد' : 'Amount refunded', invoice.settlement.refundedHalalas!]] : []),
                  ].map(([label, value]) => <div key={String(label)} className="flex justify-between gap-3"><span>{label}</span><strong className="whitespace-nowrap">{formatCurrency(Number(value), fmtLocale)}</strong></div>)}
                </>}
              </div>}
            </div>
          </div>

          {/* ══ NOTES ════════════════════════════════════════════════════════════ */}
          {invoice.notes && (
            <div className="invoice-notes p-4 rounded-xl bg-amber-50 border border-amber-100">
              <p className="text-xs font-semibold text-amber-700 mb-1">{isAr ? 'ملاحظات' : 'Notes'}</p>
              <p className="text-sm text-slate-700">{invoice.notes}</p>
            </div>
          )}

        {/* ══ FOOTER ═══════════════════════════════════════════════════════════ */}
        <div className="invoice-footer border-t border-slate-200 bg-slate-50 px-4 sm:px-8 py-3">
          <div className="flex items-start justify-between gap-6">

            {/* Compliance notice */}
            <div className="text-xs text-slate-500 space-y-1 flex-1">
              {isVatRegistered ? (
                <p className="font-semibold text-slate-700">{documentLabel}</p>
              ) : (
                <>
                  <p className="font-semibold text-slate-700">{documentLabel}</p>
                  <p>
                    {isAr
                      ? 'صادر عن منشأة غير مسجّلة في ضريبة القيمة المضافة.'
                      : 'Issued by an entity that is not registered for VAT.'}
                  </p>
                </>
              )}
            </div>

            {/* Invoice ref + branding */}
            <div className="text-end text-xs text-slate-600 min-w-0">
              <p className="font-mono font-semibold text-slate-600"><bdi dir="ltr">{invoice.invoiceNumber}</bdi></p>
              <p className="mt-1 text-slate-600">{isAr ? 'نظام مسارات © 2026' : 'Masarat ERP © 2026'}</p>
            </div>
          </div>
        </div>

                </div></td></tr>
              </tbody>
            </table>
          </div>{/* final lines and totals share a single table header */}

        </div>{/* end px-8 py-6 */}

      </div>{/* end invoice document */}

      {/* ── Print CSS ── */}
      <style>{`
        #printable-invoice { overflow-wrap: anywhere; }
        @media (min-width: 640px), print {
          #printable-invoice table { table-layout: fixed; }
          #printable-invoice th { overflow-wrap: normal; word-break: normal; padding-inline: 6px; }
          #printable-invoice td { padding-inline: 6px; }
          #printable-invoice th:first-child { width: 30%; }
          #printable-invoice th:nth-child(2) { width: 10%; white-space: nowrap; }
          #printable-invoice th:last-child { width: 18%; white-space: nowrap; }
        }
        #printable-invoice .invoice-final-totals > td { padding: 16px 0 0; }
        #printable-invoice .invoice-brand img { max-width: 40%; flex-shrink: 0; }
        @media screen and (max-width: 639px) {
          .invoice-actions > div { width: 100%; }
          .invoice-action-buttons > button { flex: 1; justify-content: center; }
          #printable-invoice table, #printable-invoice tbody { display: block; width: 100%; }
          #printable-invoice thead { display: none; }
          #printable-invoice tbody tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 8px; gap: 6px; }
          #printable-invoice td { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; padding: 6px; text-align: start; }
          #printable-invoice td:first-child { grid-column: 1 / -1; }
          #printable-invoice td[data-label]::before { content: attr(data-label); font-size: 10px; font-weight: 400; color: #475569; }
          #printable-invoice tbody .invoice-final-totals { display: block; padding: 0; }
          #printable-invoice .invoice-final-totals > td { display: block; width: 100%; padding: 12px; }
          #printable-invoice .invoice-footer > div { flex-wrap: wrap; gap: 12px; }
        }

        @media print {
          html, body { height: auto !important; overflow: visible !important; background: white !important; }
          body * { visibility: hidden; }
          /* Keep the invoice in normal page flow so long tables can paginate.
             Remove dashboard siblings and reset its ancestors, not its contents. */
          body *:not(#printable-invoice):not(#printable-invoice *):not(:has(#printable-invoice)) { display: none !important; }
          body *:has(#printable-invoice) {
            display: block !important; position: static !important;
            height: auto !important; min-height: 0 !important; max-height: none !important;
            overflow: visible !important; margin: 0 !important; padding: 0 !important;
            width: 100% !important; transform: none !important;
            background: transparent !important; box-shadow: none !important;
          }
          #printable-invoice, #printable-invoice * { visibility: visible; }
          #printable-invoice thead { display: table-header-group; }
          #printable-invoice .invoice-final-section { break-inside: avoid; }
          #printable-invoice tr, #printable-invoice .invoice-totals, #printable-invoice .invoice-parties > div, #printable-invoice .invoice-footer { break-inside: avoid; }
          #printable-invoice { font-size: 12px; }
          #printable-invoice .invoice-header { flex-direction: row; align-items: center; padding: 12px 20px; gap: 16px; }
          #printable-invoice .invoice-header h1 { font-size: 20px; }
          #printable-invoice .invoice-brand { width: auto; max-width: 58%; }
          #printable-invoice .invoice-brand p { font-size: 14px; }
          #printable-invoice .invoice-reference { padding: 8px 20px; }
          #printable-invoice .invoice-body { padding: 12px 20px; background: white; }
          #printable-invoice .invoice-lines { border: 0; border-radius: 0; }
          #printable-invoice .invoice-final-totals > td { padding: 8px 0 0; }
          #printable-invoice .invoice-final-totals .space-y-4 > * + * { margin-top: 8px; }
          #printable-invoice .invoice-notes { padding: 8px 12px; }
          #printable-invoice .invoice-notes p { font-size: 11px; line-height: 1.3; }
          #printable-invoice .invoice-body > * + * { margin-top: 12px; }
          #printable-invoice .invoice-meta, #printable-invoice .invoice-parties { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
          #printable-invoice .invoice-meta > div { padding: 4px; }
          #printable-invoice .invoice-parties > div > div { padding: 8px 10px; }
          #printable-invoice .invoice-parties p { font-size: 11px; line-height: 1.25; }
          #printable-invoice .invoice-parties .space-y-2 > * + * { margin-top: 2px; }
          #printable-invoice th, #printable-invoice td { padding: 8px; font-size: 11px; }
          #printable-invoice td p { line-height: 1.3; }
          #printable-invoice .invoice-totals > div { width: 320px; }
          #printable-invoice .invoice-totals .py-4 { padding-top: 10px; padding-bottom: 10px; }
          #printable-invoice .invoice-settlement { padding: 8px 12px; }
          #printable-invoice .invoice-footer { padding: 10px 20px; }
          #printable-invoice {
            position: static;
            width: 100%;
            max-width: 100%;
            box-shadow: none;
            print-color-adjust: exact;
            -webkit-print-color-adjust: exact;
          }
          @page {
            size: auto;
            margin: 8mm 8mm 12mm;
            @bottom-center {
              content: ${printCssText(ltrStart + invoice.invoiceNumber + ltrEnd)} "  |  " ${printCssText(isAr ? 'صفحة ' : 'Page ')} ${printCssText(ltrStart)} counter(page) " / " counter(pages) ${printCssText(ltrEnd)};
              font: 8pt Arial, sans-serif;
              color: #475569;
              direction: ${isAr ? 'rtl' : 'ltr'};
              white-space: nowrap;
            }
          }
        }
      `}</style>
    </>
  );
}
