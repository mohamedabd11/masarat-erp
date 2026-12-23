'use client';

import { BUYER_ADDRESS_FIELDS, readBuyerAddress, type BuyerAddress } from '@/lib/buyer-address';
import { directInvoiceVat } from '@/lib/direct-invoice-vat';
import { useState, useEffect, useRef } from 'react';
import { useLocale } from 'next-intl';
import { X, Plus, Trash2, FileText, Loader2 } from 'lucide-react';
import { apiFetch, ApiError } from '@/lib/api-client';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { useAuth } from '@masarat/firebase';
import { CustomerSearch, type CustomerRecord } from '@/components/customers/CustomerSearch';

const SERVICE_TYPES = [
  { value: 'flight',        ar: 'طيران',          en: 'Flight' },
  { value: 'hotel',         ar: 'فندق',           en: 'Hotel' },
  { value: 'flight_hotel',  ar: 'طيران + فندق',   en: 'Flight + Hotel' },
  { value: 'visa',          ar: 'تأشيرة',         en: 'Visa' },
  { value: 'family_visit',  ar: 'زيارة عائلية',   en: 'Family Visit' },
  { value: 'insurance',     ar: 'تأمين',          en: 'Insurance' },
  { value: 'umrah',         ar: 'عمرة',           en: 'Umrah' },
  { value: 'hajj',          ar: 'حج',             en: 'Hajj' },
  { value: 'transfer',      ar: 'نقل',            en: 'Transfer' },
  { value: 'cruise',        ar: 'رحلة بحرية',     en: 'Cruise' },
  { value: 'package',       ar: 'باقة متكاملة',   en: 'Package' },
  { value: 'other',         ar: 'خدمة أخرى',      en: 'Other Service' },
];

interface Line {
  key:              string;
  serviceType:      string;  // '__custom__' when user types a custom type
  customServiceAr?: string;  // filled when serviceType === '__custom__'
  descriptionAr:    string;
  quantity:         number;
  unitPrice:        string;
  unitDiscount:     string;
}

interface AgencyVat {
  isVatRegistered: boolean;
  vatRate:         number;
}

interface Props {
  onClose:   () => void;
  onSuccess: (invoiceId: string, invoiceNumber: string) => void;
}

const IC = 'w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white';

function blankLine(): Line {
  return { key: crypto.randomUUID(), serviceType: 'flight', descriptionAr: '', quantity: 1, unitPrice: '', unitDiscount: '' };
}

export function CreateDirectInvoiceModal({ onClose, onSuccess }: Props) {
  const {canAccess}=useSubscription();
  const locale = useLocale();
  const isAr   = locale === 'ar';
  const { user } = useAuth();
  const [customer, setCustomer] = useState<CustomerRecord | null>(null);
  const [loadingBuyer, setLoadingBuyer] = useState(false);

  const [vatInfo,       setVatInfo]       = useState<AgencyVat | null>(null);
  const [businessBuyer, setBusinessBuyer] = useState(false);
  const [buyerVatNumber, setBuyerVatNumber] = useState('');
  const [buyerAddress, setBuyerAddress] = useState<Record<string, string>>({});
  const [buyerNameAr,   setBuyerNameAr]   = useState('');
  const [buyerPhone,    setBuyerPhone]    = useState('');
  const [dueDate,       setDueDate]       = useState('');
  const [notes,         setNotes]         = useState('');
  const [lines,         setLines]         = useState<Line[]>([blankLine()]);
  const [submitting,    setSubmitting]    = useState(false);
  const [error,         setError]         = useState('');

  // A lost response must reuse the same key for this open form.
  const attempt = useRef<string | null>(null);

  // A failed settings request does not imply that the agency is unregistered.
  const [vatFailed, setVatFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    apiFetch<{ agency: AgencyVat }>('/api/settings?view=vat')
      .then(({agency}) => {
        if (!current) return;
        if (typeof agency?.isVatRegistered !== 'boolean'
            || (agency.isVatRegistered && directInvoiceVat(0, agency.vatRate) === null)) {
          setVatFailed(true);
          return;
        }
        setVatInfo(agency);
      })
      .catch(() => { if (current) setVatFailed(true); });
    return () => { current = false; };
  }, [retry]);

  const isVat  = vatInfo?.isVatRegistered ?? false;
  const vatPct = vatInfo?.vatRate ?? 15;

  async function selectBuyer(record: CustomerRecord) {
    setLoadingBuyer(true);
    setError('');
    try {
      const { customer: billing } = await apiFetch<{ customer: {
        nameAr: string; nameEn: string | null; phone: string | null; vatNumber: string | null; nationalAddress: BuyerAddress | null;
      } }>(`/api/invoices/customer-options?id=${encodeURIComponent(record.id)}`, { cache: 'no-store' });
      setCustomer({ ...record, nameAr: billing.nameAr, nameEn: billing.nameEn ?? undefined,
        phone: billing.phone ?? '', vatNumber: billing.vatNumber ?? undefined });
      setBuyerNameAr(billing.nameAr);
      setBuyerPhone(billing.phone ?? '');
      setBuyerVatNumber(billing.vatNumber ?? '');
      setBusinessBuyer(isVat && !!billing.vatNumber);
      setBuyerAddress(billing.nationalAddress ?? {});
    } catch (err) {
      setError(err instanceof Error ? err.message : (isAr ? 'تعذّر تحميل بيانات المشتري' : 'Could not load buyer details'));
    } finally {
      setLoadingBuyer(false);
    }
  }

  // Match the API rounding order: price in halalas, then per-line VAT.
  const validQuantity = (q: number) => Number.isSafeInteger(q) && q > 0;
  const toHalalas = (value: string) => Math.round(Number(value) * 100);
  const netOf = (l: Line) => validQuantity(l.quantity)
    ? (toHalalas(l.unitPrice) - toHalalas(l.unitDiscount)) * l.quantity : 0;
  const vatOf = (net: number) => directInvoiceVat(net, isVat ? vatPct : 0) ?? NaN;
  const subtotalHalalas = lines.reduce((sum, l) => sum + netOf(l), 0);
  const vatHalalas = lines.reduce((sum, l) => sum + vatOf(netOf(l)), 0);
  const totalHalalas = subtotalHalalas + vatHalalas;

  function fmt(halalas: number) {
    if (!Number.isSafeInteger(halalas)) return '—';
    return (halalas / 100).toLocaleString(isAr ? 'ar-SA' : 'en-SA', {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  }

  function addLine() { setLines(p => [...p, blankLine()]); }
  function delLine(key: string) { setLines(p => p.filter(l => l.key !== key)); }
  function setLine<K extends keyof Line>(key: string, field: K, val: Line[K]) {
    setLines(p => p.map(l => l.key === key ? { ...l, [field]: val } : l));
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!vatInfo || submitting || loadingBuyer) return;
    setError('');

    if (businessBuyer && (!/^3\d{13}3$/.test(buyerVatNumber.trim()) || !readBuyerAddress(buyerAddress))) {
      setError(isAr ? 'أدخل الرقم الضريبي والعنوان الوطني الكامل للمشتري.' : 'Enter the buyer’s VAT number and complete national address.');
      return;
    }
    if (!buyerNameAr.trim()) {
      setError(isAr ? 'اسم العميل مطلوب' : 'Customer name is required');
      return;
    }
    if (lines.some(l => !l.descriptionAr.trim())) {
      setError(isAr ? 'أدخل وصفاً لكل بند' : 'Enter a description for each line');
      return;
    }
    if (lines.some(l => !validQuantity(l.quantity))) {
      setError(isAr ? 'الكمية يجب أن تكون عدداً صحيحاً موجباً' : 'Enter a positive whole quantity for each line');
      return;
    }
    if (lines.some(l => toHalalas(l.unitDiscount) < 0 || toHalalas(l.unitDiscount) > toHalalas(l.unitPrice))) {
      setError(isAr ? 'خصم الوحدة يجب أن يكون بين صفر وسعرها' : 'The unit discount must be between zero and the unit price');
      return;
    }
    if (!Number.isSafeInteger(totalHalalas)) {
      setError(isAr ? 'تحقق من المبالغ ومعدل ضريبة المنشأة' : 'Check the amounts and agency VAT rate');
      return;
    }
    if (totalHalalas <= 0) {
      setError(isAr ? 'يجب أن يكون الإجمالي أكبر من صفر' : 'Total must be greater than zero');
      return;
    }

    setSubmitting(true);
    try {
      attempt.current ??= crypto.randomUUID();
      const data = await apiFetch<{ id: string; invoiceNumber: string }>('/api/invoices/create-direct', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: attempt.current,
          expectedVat: { isVatRegistered: isVat, vatRate: vatPct },
          buyerNameAr:  buyerNameAr.trim(),
          ...(businessBuyer ? { buyerVatNumber: buyerVatNumber.trim(), buyerAddress: readBuyerAddress(buyerAddress) } : {}),
          buyerNameEn:  customer?.nameEn,
          buyerPhone:   buyerPhone.trim() || undefined,
          customerId:   customer?.id,
          dueDate:      dueDate || undefined,
          notes:        notes.trim() || undefined,
          lines: lines.map(l => ({
            serviceType:      l.serviceType === '__custom__' ? (l.customServiceAr?.trim() || 'other') : l.serviceType,
            descriptionAr:    l.descriptionAr.trim(),
            quantity:         l.quantity,
            unitPriceHalalas: toHalalas(l.unitPrice),
            unitDiscountHalalas: toHalalas(l.unitDiscount),
          })),
        }),
      });
      onSuccess(data.id, data.invoiceNumber);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VAT_SETTINGS_CHANGED') {
        // The server rejected this attempt without a posting. Keep the inputs,
        // reload the preview and require another explicit click to issue.
        attempt.current = null;
        setVatInfo(null);
        setVatFailed(false);
        setRetry(n => n + 1);
        setError(isAr ? 'تغيّرت إعدادات الضريبة. راجع الإجمالي الجديد ثم أكّد الإصدار.'
          : 'VAT settings changed. Review the new total, then confirm issuance.');
        return;
      }
      setError(err instanceof Error ? err.message : (isAr ? 'خطأ في الخادم' : 'Server error'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-white w-full sm:max-w-xl sm:rounded-2xl rounded-t-2xl max-h-[94dvh] flex flex-col shadow-2xl animate-slide-up sm:animate-none">

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 flex-shrink-0">
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 transition-colors">
            <X size={18} className="text-slate-500" />
          </button>
          <div className="text-center">
            <h2 className="font-bold text-slate-900 text-base">
              {isAr ? 'إنشاء فاتورة جديدة' : 'New Invoice'}
            </h2>
            {vatInfo && (
              <p className="text-[11px] text-slate-400 mt-0.5">
                {isVat
                  ? (isAr ? `فاتورة ضريبية — ضريبة ${vatPct}%` : `Tax Invoice — ${vatPct}% VAT`)
                  : (isAr ? 'فاتورة تجارية — بدون ضريبة' : 'Commercial Invoice — No VAT')}
              </p>
            )}
          </div>
          <div className="w-8" />
        </div>

        {/* Scrollable body */}
        <form id="direct-invoice-form" onSubmit={submit} className="flex-1 overflow-y-auto px-4 py-4 space-y-5">

          <fieldset disabled={submitting} className="space-y-5">
          {/* ── Customer ──────────────────────────────────────────── */}
          <section className="space-y-3">
            <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">
              {isAr ? 'بيانات العميل' : 'Customer'}
            </h3>
            <div className="grid grid-cols-2 gap-3">
              {user?.agencyId && <div className="col-span-2">
                {customer ? <button type="button" className="rounded-lg border px-3 py-2 text-sm text-brand-700" onClick={() => { setCustomer(null); setBusinessBuyer(false); setBuyerVatNumber(''); setBuyerAddress({}); }}>
                  {isAr ? 'تغيير العميل المرتبط' : 'Change linked customer'}
                </button> : loadingBuyer ? <p role="status" className="text-sm">{isAr ? 'جارٍ تحميل بيانات المشتري…' : 'Loading buyer details…'}</p>
                  : <CustomerSearch agencyId={user.agencyId} searchPath="/api/invoices/customer-options" allowCreate={canAccess('customers')} onSelect={record => void selectBuyer(record)} />}
              </div>}
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? 'اسم العميل *' : 'Customer Name *'}
                </label>
                <input
                  className={IC}
                  value={buyerNameAr}
                  readOnly={!!customer}
                  onChange={e => setBuyerNameAr(e.target.value)}
                  placeholder={isAr ? 'الاسم الكامل للعميل' : 'Full customer name'}
                />
              </div>
              {isVat && <label className="col-span-2 flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={businessBuyer} disabled={!!customer?.vatNumber}
                  onChange={event => setBusinessBuyer(event.target.checked)} />
                {isAr ? 'فاتورة لمنشأة (B2B)' : 'Business invoice (B2B)'}
              </label>}
              {businessBuyer && (
                <>
                  <label className="col-span-2 text-sm">
                    {isAr ? 'الرقم الضريبي للمشتري' : 'Buyer VAT number'}
                    <input className={IC} dir="ltr" inputMode="numeric" maxLength={15}
                      value={buyerVatNumber} readOnly={!!customer?.vatNumber}
                      onChange={event => setBuyerVatNumber(event.target.value)} />
                  </label>
                  {BUYER_ADDRESS_FIELDS.map(([key, ar, en]) => <label key={key} className="text-sm">
                    {isAr ? ar : en}
                    <input className={IC} value={buyerAddress[key] ?? ''}
                      inputMode={key === 'buildingNumber' || key === 'postalCode' ? 'numeric' : 'text'}
                      onChange={event => setBuyerAddress(previous => ({ ...previous, [key]: event.target.value }))} />
                  </label>)}
                </>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? 'رقم الجوال' : 'Mobile'}
                </label>
                <input
                  className={IC}
                  value={buyerPhone}
                  onChange={e => setBuyerPhone(e.target.value)}
                  placeholder="05xxxxxxxx"
                  dir="ltr"
                  inputMode="tel"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? 'تاريخ الاستحقاق' : 'Due Date'}
                </label>
                <input
                  type="date"
                  className={IC}
                  value={dueDate}
                  onChange={e => setDueDate(e.target.value)}
                />
              </div>
            </div>
          </section>

          {/* ── Invoice lines ──────────────────────────────────────── */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">
                {isAr ? 'بنود الفاتورة' : 'Invoice Lines'}
              </h3>
              <button
                type="button"
                onClick={addLine}
                className="flex items-center gap-1.5 text-xs font-semibold text-brand-600 hover:text-brand-700 transition-colors"
              >
                <Plus size={14} strokeWidth={2.5} />
                {isAr ? 'إضافة بند' : 'Add Line'}
              </button>
            </div>

            <div className="space-y-3">
              {lines.map((line, idx) => {
                const lineNet   = netOf(line);
                const lineVat   = vatOf(lineNet);
                const lineTotal = lineNet + lineVat;
                return (
                  <div key={line.key} className="rounded-xl border border-slate-200 p-3 bg-slate-50/60 space-y-2.5">
                    {/* Row header */}
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-400">
                        {isAr ? `بند ${idx + 1}` : `Line ${idx + 1}`}
                      </span>
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => delLine(line.key)}
                          className="p-1 rounded-lg hover:bg-red-50 text-red-400 hover:text-red-600 transition-colors"
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>

                    {/* Service type */}
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        {isAr ? 'نوع الخدمة' : 'Service Type'}
                      </label>
                      <select
                        className={IC}
                        value={line.serviceType}
                        onChange={e => setLine(line.key, 'serviceType', e.target.value)}
                      >
                        {SERVICE_TYPES.map(st => (
                          <option key={st.value} value={st.value}>
                            {isAr ? st.ar : st.en}
                          </option>
                        ))}
                        <option value="__custom__">
                          {isAr ? '➕ أضف نوع جديد...' : '➕ Add custom type...'}
                        </option>
                      </select>
                      {line.serviceType === '__custom__' && (
                        <input
                          className={`${IC} mt-1.5`}
                          placeholder={isAr ? 'اكتب نوع الخدمة...' : 'Type service name...'}
                          value={line.customServiceAr ?? ''}
                          onChange={e => setLine(line.key, 'customServiceAr', e.target.value)}
                          autoFocus
                        />
                      )}
                    </div>

                    {/* Description */}
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">
                        {isAr ? 'الوصف *' : 'Description *'}
                      </label>
                      <input
                        className={IC}
                        value={line.descriptionAr}
                        onChange={e => setLine(line.key, 'descriptionAr', e.target.value)}
                        placeholder={isAr ? 'مثال: تذكرة طيران الرياض – دبي' : 'e.g. Flight ticket RUH – DXB'}
                      />
                    </div>

                    {/* Qty + Price */}
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          {isAr ? 'الكمية' : 'Qty'}
                        </label>
                        <input
                          type="number"
                          min={1}
                          className={IC}
                          step={1} required
                          value={Number.isNaN(line.quantity) ? '' : line.quantity}
                          onChange={e => setLine(line.key, 'quantity', e.target.valueAsNumber)}
                          dir="ltr"
                          inputMode="numeric"
                        />
                      </div>
                      <label className="block text-xs font-medium text-slate-600">
                        {isAr ? 'خصم الوحدة (ريال)' : 'Unit Discount (SAR)'}
                        <input type="number" step="0.01" min={0} max={Number(line.unitPrice)} className={`${IC} mt-1`}
                          value={line.unitDiscount} onChange={event => setLine(line.key, 'unitDiscount', event.target.value)} dir="ltr" inputMode="decimal" />
                      </label>
                      <div>
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          {isAr ? 'السعر (ريال)' : 'Unit Price (SAR)'}
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min={0}
                          className={IC}
                          value={line.unitPrice}
                          onChange={e => setLine(line.key, 'unitPrice', e.target.value)}
                          placeholder="0.00"
                          dir="ltr"
                          inputMode="decimal"
                        />
                      </div>
                    </div>

                    {/* Line subtotal badge */}
                    {vatInfo && lineTotal > 0 && (
                      <div className="flex justify-end">
                        <span className="text-[11px] text-slate-500">
                          {isAr ? 'إجمالي البند:' : 'Line total:'}&nbsp;
                          <span className="font-bold text-slate-700">{fmt(lineTotal)} {isAr ? 'ر.س' : 'SAR'}</span>
                          {isVat && lineVat > 0 && (
                            <span className="text-slate-400"> ({isAr ? 'شامل ضريبة' : 'incl. VAT'} {fmt(lineVat)})</span>
                          )}
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* ── Notes ─────────────────────────────────────────────── */}
          <section>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isAr ? 'ملاحظات (اختياري)' : 'Notes (optional)'}
            </label>
            <textarea
              className={IC + ' resize-none'}
              rows={2}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder={isAr ? 'أي تفاصيل إضافية...' : 'Additional details...'}
            />
          </section>

          {/* ── Summary ───────────────────────────────────────────── */}
          {vatInfo && totalHalalas > 0 && (
            <div className="rounded-xl bg-slate-900 text-white p-4 space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-slate-300">{isAr ? 'المجموع (قبل الضريبة)' : 'Subtotal (excl. VAT)'}</span>
                <span>{fmt(subtotalHalalas)} {isAr ? 'ر.س' : 'SAR'}</span>
              </div>
              {isVat && (
                <div className="flex justify-between text-sm">
                  <span className="text-slate-300">
                    {isAr ? `ضريبة القيمة المضافة ${vatPct}%` : `VAT ${vatPct}%`}
                  </span>
                  <span>{fmt(vatHalalas)} {isAr ? 'ر.س' : 'SAR'}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-lg border-t border-white/10 pt-2.5">
                <span>{isAr ? 'الإجمالي' : 'Total'}</span>
                <span className="text-emerald-400">{fmt(totalHalalas)} {isAr ? 'ر.س' : 'SAR'}</span>
              </div>
            </div>
          )}

          {vatFailed && (
            <div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">
              {isAr ? 'تعذر التحقق من إعدادات الضريبة. أعد المحاولة قبل الإصدار.' : 'Unable to verify VAT settings. Retry before issuing the invoice.'}
              <button type="button" className="ms-2 font-bold underline"
                onClick={() => { setVatFailed(false); setRetry(n => n + 1); }}>
                {isAr ? 'إعادة المحاولة' : 'Retry'}
              </button>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          </fieldset>
          <div className="h-2" />
        </form>

        {/* Footer */}
        <div className="border-t border-slate-100 px-4 py-3 flex gap-3 flex-shrink-0 bg-white rounded-b-2xl">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-700 font-medium text-sm hover:bg-slate-50 transition-colors"
          >
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
          <button
            type="submit"
            form="direct-invoice-form"
            disabled={submitting || !vatInfo || totalHalalas <= 0}
            className="flex-1 py-2.5 rounded-xl bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors"
          >
            {submitting
              ? <Loader2 size={16} className="animate-spin" />
              : <FileText size={16} />}
            {submitting
              ? (isAr ? 'جارٍ الإنشاء...' : 'Creating...')
              : (isAr ? 'إنشاء الفاتورة' : 'Create Invoice')}
          </button>
        </div>
      </div>
    </div>
  );
}
