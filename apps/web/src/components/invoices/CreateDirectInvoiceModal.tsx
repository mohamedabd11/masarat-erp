'use client';

import { BUYER_ADDRESS_FIELDS, readBuyerAddress, type BuyerAddress } from '@/lib/buyer-address';
import { directLineErrors } from '@/lib/direct-invoice-validation';
import { isStrictIsoDate } from '@/lib/report-dates';
import { formatDate } from '@/lib/utils';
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
  const {canWrite}=useSubscription();
  const locale = useLocale();
  const isAr   = locale === 'ar';
  const { user } = useAuth();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [touchedFields, setTouchedFields] = useState<Set<string>>(new Set());
  const markTouched = (field: string) => setTouchedFields(previous => new Set(previous).add(field));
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

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLElement>('button, input, select, textarea')?.focus();
    return () => previous?.focus();
  }, []);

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
  const validBusinessBuyer = !businessBuyer || (/^3\d{13}3$/.test(buyerVatNumber.trim()) && !!readBuyerAddress(buyerAddress));
  const hasLineErrors = lines.some(line => Object.values(directLineErrors(line)).some(Boolean));

  function fmt(halalas: number) {
    if (!Number.isSafeInteger(halalas)) return '—';
    return (halalas / 100).toLocaleString(isAr ? 'ar-SA-u-nu-latn' : 'en-SA', {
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
    if (!vatInfo || submitting || loadingBuyer || hasLineErrors || (!!dueDate && !isStrictIsoDate(dueDate))) return;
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
      onClick={e => { if (!submitting && e.target === e.currentTarget) onClose(); }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="direct-invoice-title" onKeyDown={event => {
        if (event.key === 'Escape' && !submitting) { event.preventDefault(); onClose(); }
        if (event.key === 'Tab') { const fields = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]')); const first = fields[0], last = fields.at(-1); if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }
      }} className="bg-white w-full sm:max-w-xl sm:rounded-2xl rounded-t-2xl max-h-[94dvh] flex flex-col shadow-2xl animate-slide-up sm:animate-none">

        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 flex-shrink-0">
          <button type="button" aria-label={isAr ? 'إغلاق إنشاء الفاتورة' : 'Close new invoice'} disabled={submitting} onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 transition-colors">
            <X size={18} className="text-slate-500" />
          </button>
          <div className="text-center">
            <h2 id="direct-invoice-title" className="font-bold text-slate-900 text-base">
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
        <form id="direct-invoice-form" noValidate onSubmit={submit} className="flex-1 overflow-y-auto px-4 py-4 space-y-5">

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
                  : <CustomerSearch agencyId={user.agencyId} searchPath="/api/invoices/customer-options" allowCreate={canWrite('customers')} onSelect={record => void selectBuyer(record)} />}
              </div>}
              <div className="col-span-2">
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  {isAr ? 'اسم العميل *' : 'Customer Name *'}
                </label>
                <input
                  className={IC}
                  aria-label={isAr ? 'اسم العميل' : 'Customer name'} aria-required="true" onBlur={() => markTouched('buyer')} aria-invalid={touchedFields.has('buyer') && !buyerNameAr.trim()} aria-describedby={touchedFields.has('buyer') && !buyerNameAr.trim() ? 'buyer-name-error' : undefined} value={buyerNameAr}
                  readOnly={!!customer}
                  onChange={e => setBuyerNameAr(e.target.value)}
                  placeholder={isAr ? 'الاسم الكامل للعميل' : 'Full customer name'}
                />{touchedFields.has('buyer') && !buyerNameAr.trim() && <p id="buyer-name-error" className="mt-1 text-xs text-red-700">{isAr ? 'اسم العميل مطلوب.' : 'Customer name is required.'}</p>}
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
                      aria-invalid={touchedFields.has('vat') && !/^3\d{13}3$/.test(buyerVatNumber.trim())} onBlur={() => markTouched('vat')} value={buyerVatNumber} readOnly={!!customer?.vatNumber}
                      onChange={event => setBuyerVatNumber(event.target.value)} />
                    {touchedFields.has('vat') && !/^3\d{13}3$/.test(buyerVatNumber.trim()) && <span role="alert" className="block text-xs text-red-700">{isAr ? 'أدخل 15 رقمًا تبدأ وتنتهي بـ3.' : 'Enter 15 digits starting and ending in 3.'}</span>}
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
                  aria-label={isAr ? 'رقم الجوال' : 'Mobile'} value={buyerPhone}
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
                  type="text" inputMode="numeric" placeholder="YYYY-MM-DD"
                  className={IC}
                  lang={locale} dir="ltr" aria-label={isAr ? 'تاريخ الاستحقاق' : 'Due date'} aria-invalid={!!dueDate && !isStrictIsoDate(dueDate)} aria-describedby="direct-due-date-hint" value={dueDate}
                  onChange={e => setDueDate(e.target.value)}
                /><p id="direct-due-date-hint" className="mt-1 text-xs text-slate-600">{dueDate && isStrictIsoDate(dueDate) ? formatDate(dueDate, locale) : (isAr ? 'اختياري — أدخل سنة-شهر-يوم، مثال 2027-01-15' : 'Optional — year-month-day, e.g. 2027-01-15')}</p>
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
                const fieldErrors = directLineErrors(line);
                const lineNet   = netOf(line);
                const lineVat   = vatOf(lineNet);
                const lineTotal = lineNet + lineVat;
                return (
                  <div key={line.key} className="rounded-xl border border-slate-200 p-3 bg-surface-elevated space-y-2.5">
                    {/* Row header */}
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-content-secondary">
                        {isAr ? `بند ${idx + 1}` : `Line ${idx + 1}`}
                      </span>
                      {lines.length > 1 && (
                        <button
                          type="button"
                          aria-label={isAr ? `حذف البند ${idx + 1}` : `Remove line ${idx + 1}`} onClick={() => delLine(line.key)}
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
                        aria-label={isAr ? `نوع الخدمة للبند ${idx + 1}` : `Service type for line ${idx + 1}`} value={line.serviceType}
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
                          aria-label={isAr ? 'نوع خدمة مخصص' : 'Custom service type'} value={line.customServiceAr ?? ''}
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
                        aria-label={isAr ? `وصف البند ${idx + 1}` : `Description for line ${idx + 1}`} aria-required="true" onBlur={() => markTouched(line.key)} aria-invalid={touchedFields.has(line.key) && fieldErrors.description} value={line.descriptionAr}
                        onChange={e => setLine(line.key, 'descriptionAr', e.target.value)}
                        placeholder={isAr ? 'مثال: تذكرة طيران الرياض – دبي' : 'e.g. Flight ticket RUH – DXB'}
                      />{touchedFields.has(line.key) && fieldErrors.description && <p className="mt-1 text-xs text-red-700">{isAr ? 'وصف البند مطلوب.' : 'Line description is required.'}</p>}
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
                          aria-label={isAr ? `كمية البند ${idx + 1}` : `Quantity for line ${idx + 1}`} aria-invalid={fieldErrors.quantity} aria-describedby={fieldErrors.quantity ? `quantity-error-${line.key}` : undefined} value={Number.isNaN(line.quantity) ? '' : line.quantity}
                          onChange={e => setLine(line.key, 'quantity', e.target.valueAsNumber)}
                          dir="ltr"
                          inputMode="numeric"
                        />{fieldErrors.quantity && <p id={`quantity-error-${line.key}`} className="mt-1 text-xs text-red-700">{isAr ? 'أدخل كمية صحيحة أكبر من صفر.' : 'Enter a positive whole quantity.'}</p>}
                      </div>
                      <label className="block text-xs font-medium text-slate-600">
                        {isAr ? 'خصم الوحدة (ريال)' : 'Unit Discount (SAR)'}
                        <input type="number" step="0.01" min={0} max={Number(line.unitPrice)} className={`${IC} mt-1`}
                          aria-label={isAr ? 'خصم الوحدة (ريال)' : 'Unit Discount (SAR)'} aria-invalid={fieldErrors.discount} aria-describedby={fieldErrors.discount ? `discount-error-${line.key}` : undefined} value={line.unitDiscount} onChange={event => setLine(line.key, 'unitDiscount', event.target.value)} dir="ltr" inputMode="decimal" />
                        {fieldErrors.discount && <span id={`discount-error-${line.key}`} role="alert" className="mt-1 block text-xs text-red-700">{isAr ? 'خصم الوحدة يجب أن يكون بين صفر وسعر الوحدة.' : 'Unit discount must be between zero and the unit price.'}</span>}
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
                          aria-label={isAr ? `سعر وحدة البند ${idx + 1}` : `Unit price for line ${idx + 1}`} aria-invalid={fieldErrors.price && line.unitPrice !== ''} aria-describedby={fieldErrors.price && line.unitPrice !== '' ? `price-error-${line.key}` : undefined} value={line.unitPrice}
                          onChange={e => setLine(line.key, 'unitPrice', e.target.value)}
                          placeholder="0.00"
                          dir="ltr"
                          inputMode="decimal"
                        />{fieldErrors.price && line.unitPrice !== '' && <p id={`price-error-${line.key}`} className="mt-1 text-xs text-red-700">{isAr ? 'أدخل سعرًا صحيحًا لا يقل عن صفر.' : 'Enter a valid nonnegative price.'}</p>}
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
              aria-label={isAr ? 'ملاحظات الفاتورة' : 'Invoice notes'} value={notes}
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

          {hasLineErrors && <p role="status" className="text-xs text-slate-600">{isAr ? 'أكمل وصف كل بند والكمية والسعر، وصحّح الخصم قبل الإصدار.' : 'Complete each description, quantity and price, and correct discounts before issuing.'}</p>}
          {!validBusinessBuyer && <p role="status" className="text-xs text-slate-600">{isAr ? 'أكمل الرقم الضريبي والعنوان الوطني للمشتري قبل الإصدار.' : 'Complete the buyer VAT number and national address before issuing.'}</p>}
          {/* Error */}
          {error && (
            <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          </fieldset>
          <div className="h-2" />
        </form>

        {/* Footer */}
        <div className="border-t border-slate-100 px-4 py-3 flex gap-3 flex-shrink-0 bg-white rounded-b-2xl">
          <button
            type="button" disabled={submitting}
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-slate-200 text-slate-700 font-medium text-sm hover:bg-slate-50 transition-colors"
          >
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
          <button
            type="submit"
            form="direct-invoice-form"
            disabled={submitting || loadingBuyer || !vatInfo || !buyerNameAr.trim() || hasLineErrors || (!!dueDate && !isStrictIsoDate(dueDate)) || !validBusinessBuyer || !Number.isSafeInteger(totalHalalas) || totalHalalas <= 0}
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
