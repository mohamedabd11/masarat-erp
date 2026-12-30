'use client';

import { amountInArabicWords } from '@/lib/sar-words';
import { useLocale } from 'next-intl';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PaymentVoucherData {
  voucherNumber: string;
  recordId: string;
  issuedDate: Date;
  amountHalalas: number;
  paymentMethod: string;
  reference?: string;
  isRefund?: boolean;
  originalPayment?: { id: string; voucherNumber: string | null; reference: string | null } | null;
  status?: string;
  notes?: string;
  bookingNumber?: string;
  payeeName: string;
  /** @deprecated use payeeName */
  supplierName?: string;
  expenseCategory?: string;
  agency: {
    nameAr: string;
    nameEn: string;
    logoUrl?: string;
    address?: {
      streetName?: string;
      buildingNumber?: string;
      district?: string;
      city?: string;
      postalCode?: string;
    };
    phone?: string;
    vatNumber?: string;
    crNumber?: string;
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────


function formatAmountSAR(halalas: number): string {
  return (halalas / 100).toLocaleString('en-SA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const PAYMENT_METHOD_LABELS: Record<string, { ar: string; en: string }> = {
  cash:          { ar: 'نقداً',           en: 'Cash' },
  bank_transfer: { ar: 'تحويل بنكي',     en: 'Bank Transfer' },
  card:          { ar: 'بطاقة ائتمان',   en: 'Credit/Debit Card' },
  online:        { ar: 'دفع إلكتروني',   en: 'Online Payment' },
  check:         { ar: 'شيك',            en: 'Cheque' },
};

function formatDate(d: Date, locale: string): string {
  return d.toLocaleDateString(locale, { calendar: 'gregory', year: 'numeric', month: '2-digit', day: '2-digit' });
}

// ─── Component ────────────────────────────────────────────────────────────────

const EXPENSE_CATEGORY_LABELS: Record<string, { ar: string; en: string }> = {
  supplier:    { ar: 'مورد خدمة',      en: 'Service Supplier'  },
  operational: { ar: 'مصاريف تشغيلية', en: 'Operating Expenses' },
  salaries:    { ar: 'رواتب وأجور',    en: 'Salaries & Wages'  },
  office:      { ar: 'مصاريف مكتبية',  en: 'Office Expenses'   },
  other:       { ar: 'أخرى',           en: 'Other'              },
};

export function PrintablePaymentVoucher({ data }: { data: PaymentVoucherData }) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const displayName = data.payeeName || data.supplierName || '';
  const amtSAR   = formatAmountSAR(Math.abs(data.amountHalalas));
  const refund = data.isRefund || data.amountHalalas < 0;
  const title = isAr ? (refund ? 'سند استرداد مبلغ مصروف' : 'سند صرف') : (refund ? 'Payment Refund Voucher' : 'Payment Voucher');
  const amtWords = amountInArabicWords(data.amountHalalas);
  const method   = PAYMENT_METHOD_LABELS[data.paymentMethod] ?? { ar: data.paymentMethod, en: data.paymentMethod };
  const category = data.expenseCategory ? (EXPENSE_CATEGORY_LABELS[data.expenseCategory] ?? null) : null;
  const addr     = data.agency.address;
  const addrLine = [addr?.streetName, addr?.district, addr?.city].filter(Boolean).join(isAr ? '، ' : ', ');
  const agencyName = isAr ? (data.agency.nameAr || data.agency.nameEn) : (data.agency.nameEn || data.agency.nameAr);
  const dateStr  = formatDate(data.issuedDate, fmtLocale);

  return (
    <div
      id="payment-voucher"
      dir={isAr ? 'rtl' : 'ltr'}
      className="bg-white font-sans text-slate-900 w-[210mm] min-h-[148mm] mx-auto print:shadow-none print:w-full"
      style={{ fontFamily: '"Segoe UI", Tahoma, Arial, sans-serif' }}
    >
      {/* ── Agency Header ──────────────────────────────────────────────────── */}
      <div className="border-b-2 border-slate-700 pb-4 mb-4 px-8 pt-6">
        <div className="flex justify-between items-start">
          <div className="text-start">
            <p className="text-xl font-bold text-slate-900 leading-snug">{agencyName}</p>
            {addrLine && <p className="text-xs text-slate-500 mt-0.5">{addrLine}</p>}
            {data.agency.phone && <p className="text-xs text-slate-500">{data.agency.phone}</p>}
            {data.agency.vatNumber && (
              <p className="text-xs text-slate-500">{isAr ? 'الرقم الضريبي' : 'VAT number'}: {data.agency.vatNumber}</p>
            )}
          </div>

          {/* Title — logo replaces "ص" when available */}
          <div className="text-center flex flex-col items-center gap-1">
            {data.agency.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={data.agency.logoUrl}
                alt={agencyName}
                style={{ height: 56, width: 'auto', objectFit: 'contain', maxWidth: 120 }}
              />
            ) : (
              <div className="w-14 h-14 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center text-xl font-black text-red-600 select-none">
                {isAr ? 'ص' : 'P'}
              </div>
            )}
            <p data-document-title className="text-base font-black text-slate-900 tracking-tight mt-1">{title}</p>
          </div>
        </div>
      </div>

      {/* ── Voucher Meta ──────────────────────────────────────────────────── */}
      <div className="px-8 mb-4">
        <div className="flex justify-between items-center bg-slate-50 border border-slate-200 rounded-lg px-5 py-3">
          <div className="text-start">
            <p className="text-[10px] text-slate-400 mb-0.5">{isAr ? 'رقم السند' : 'Voucher number'}</p>
            <p className="text-sm font-bold text-slate-900 font-mono" dir="ltr">{data.voucherNumber}</p>
          </div>
          <div className="text-center">
            <p className="text-[10px] text-slate-400 mb-0.5">{isAr ? 'التاريخ' : 'Date'}</p>
            <p className="text-sm font-bold text-slate-900 font-mono" dir="ltr">{dateStr}</p>
          </div>
        </div>
      </div>

      {data.status === 'reversed' && !refund && <p className="mx-8 mb-3 border border-slate-300 p-2 text-sm">{isAr ? 'سند أصلي معكوس؛ لا يمثل صرفًا جديدًا.' : 'Reversed original voucher; this is not a new disbursement.'}</p>}
      {/* ── Body ──────────────────────────────────────────────────────────── */}
      <div className="px-8 space-y-3">

        {/* Paid to */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <div className="bg-slate-700 px-4 py-1.5 flex justify-between items-center">
            <p className="text-white text-xs font-semibold">{isAr ? (refund ? 'استُرد من' : 'صُرف إلى') : (refund ? 'Recovered from' : 'Paid to')}</p>
            {category && (
              <p className="text-slate-300 text-[10px]">{isAr ? category.ar : category.en}</p>
            )}
          </div>
          <div className="px-4 py-3">
            <div className="text-start">
              <p className="font-bold text-slate-900 text-sm">{displayName}</p>
            </div>
          </div>
        </div>

        {/* Amount */}
        <div className="border-2 border-red-400 rounded-lg overflow-hidden">
          <div className="bg-red-600 px-4 py-1.5 flex justify-between items-center">
            <p className="text-white text-xs font-semibold">{isAr ? (refund ? 'المبلغ المسترد' : 'مبلغ وقدره') : (refund ? 'Amount recovered' : 'Amount paid')}</p>
            <p className="text-white text-xs font-semibold">{isAr ? 'ر.س' : 'SAR'}</p>
          </div>
          <div className="px-4 py-3">
            <div className="flex justify-between items-center mb-2">
              <p className="text-2xl font-black text-red-700 font-mono" dir="ltr">{amtSAR}</p>
              <p className="text-sm font-semibold text-red-700">{amtSAR} {isAr ? 'ريال سعودي' : 'Saudi riyals'}</p>
            </div>
            <div className="border-t border-dashed border-slate-200 pt-2">
              <p className="text-xs text-slate-600 leading-relaxed">{isAr ? amtWords : `${amtSAR} Saudi riyals only`}</p>
            </div>
          </div>
        </div>

        {/* Details */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <table className="w-full text-xs">
            <tbody className="divide-y divide-slate-100">
              {data.bookingNumber && (
                <tr>
                  <td className="px-4 py-2 text-slate-500 text-start w-1/3">{isAr ? 'رقم الحجز' : 'Booking number'}</td>
                  <td className="px-4 py-2 font-mono font-semibold text-slate-900 text-start">{data.bookingNumber}</td>
                </tr>
              )}
              <tr>
                <td className="px-4 py-2 text-slate-500 text-start">{isAr ? 'طريقة الدفع' : 'Payment method'}</td>
                <td className="px-4 py-2 font-semibold text-slate-900 text-start">{isAr ? method.ar : method.en}</td>
              </tr>
              {refund && <tr><td className="px-4 py-2">{isAr ? 'سند الصرف الأصلي' : 'Original payment voucher'}</td>
                <td className="px-4 py-2">{data.originalPayment ? <a href={`/${locale}/supplier-payments/${encodeURIComponent(data.originalPayment.id)}`}>
                  <bdi>{data.originalPayment.voucherNumber || (isAr ? 'رقم تجاري غير مسجل' : 'Document number not recorded')}</bdi></a>
                  : (isAr ? 'مرجع الأصل غير متاح' : 'Original reference unavailable')}</td></tr>}
              {data.reference && (
                <tr>
                  <td className="px-4 py-2 text-slate-500 text-start">{isAr ? 'رقم المرجع' : 'Reference number'}</td>
                  <td className="px-4 py-2 font-mono text-slate-900 text-start">{data.reference}</td>
                </tr>
              )}
              {data.notes && (
                <tr>
                  <td className="px-4 py-2 text-slate-500 text-start">{isAr ? 'ملاحظات' : 'Notes'}</td>
                  <td className="px-4 py-2 text-slate-700 text-start">{data.notes}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Signatures */}
        <div className="flex gap-6 mt-6 pt-4 border-t border-dashed border-slate-300">
          <div className="flex-1 text-center">
            <p className="text-xs text-slate-500 mb-8">{isAr ? 'المعتمد' : 'Authorized by'}</p>
            <div className="border-b border-slate-400 mx-4" />
            <p className="text-[10px] text-slate-400 mt-1">{agencyName}</p>
          </div>
          <div className="flex-1 text-center">
            <p className="text-xs text-slate-500 mb-8">{isAr ? (refund ? 'أُعيد من' : 'المستلم') : (refund ? 'Returned by' : 'Received by')}</p>
            <div className="border-b border-slate-400 mx-4" />
            <p className="text-[10px] text-slate-400 mt-1">{displayName}</p>
          </div>
        </div>
      </div>

      {/* ── Footer ────────────────────────────────────────────────────────── */}
      <div className="px-8 mt-6 pb-6">
        <p className="text-center text-[9px] text-slate-400">
          {title} {data.voucherNumber} · {dateStr} · {isAr ? 'نظام مسارات' : 'Masarat ERP'}
        </p>
      </div>
    </div>
  );
}
