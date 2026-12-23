'use client';

import { bookingServiceName } from '@/lib/booking-voucher';
import { useEffect, useState } from 'react';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { CustomerSearch, type CustomerRecord } from '@/components/customers/CustomerSearch';
import { apiFetch } from '@/lib/api-client';
import { useCreateInvoice } from '@/hooks/useCloudFunctions';
import { groupPriceAmounts } from '@/lib/group-pricing';
import { formatCurrency } from '@/lib/utils';

export interface MemberBilling {
  bookingId: string | null; invoiceId: string | null; invoiceNumber: string | null; invoiceStatus: string | null;
  totalHalalas: number | null; paidHalalas: number; creditedHalalas: number; dueHalalas: number; refundableCreditHalalas: number;
  customerId?: string | null; customerName?: string | null;
}

export function GroupTaxChoice({ value, onChange, enteredHalalas, isAr, onReady }: {
  value: string; onChange: (value: string) => void; enteredHalalas: number; isAr: boolean; onReady?: (ready: boolean) => void;
}) {
  const [vat, setVat] = useState<{ isVatRegistered: boolean; vatRate: number } | null>(null);
  const [failed, setFailed] = useState(false), [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true; setFailed(false); setVat(null);
    apiFetch<{ agency: { isVatRegistered: boolean; vatRate: number } }>('/api/settings?view=vat')
      .then(data => { if (typeof data.agency?.isVatRegistered !== 'boolean' || !Number.isInteger(data.agency.vatRate)) throw new Error('Invalid tax settings'); if (current) setVat(data.agency); })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [revision, onReady]);
  let amounts: ReturnType<typeof groupPriceAmounts> | null = null;
  if (vat && value) { try { amounts = groupPriceAmounts(enteredHalalas, value === 'inclusive', vat.isVatRegistered, vat.vatRate); } catch { /* Invalid input stays visible without invented amounts. */ } }
  const valid = amounts !== null;
  useEffect(() => { onReady?.(valid); }, [valid, onReady]);
  const fmt = (amount: number) => formatCurrency(amount, isAr ? 'ar-SA' : 'en-SA');
  return <div className="space-y-2">
    <Select label={isAr ? 'طريقة عرض سعر الفرد' : 'Per-person price basis'} value={value} onChange={event => onChange(event.target.value)} required options={[
      { value: '', label: isAr ? 'اختر طريقة عرض السعر' : 'Choose price basis' },
      { value: 'inclusive', label: isAr ? 'السعر شامل الضريبة' : 'Price includes VAT' },
      { value: 'exclusive', label: isAr ? 'السعر قبل الضريبة' : 'Price before VAT' },
    ]} />
    {failed ? <p role="alert" className="text-sm text-red-700">{isAr ? 'تعذر تحميل إعداد الضريبة' : 'Could not load tax settings'} <button type="button" className="underline" onClick={() => setRevision(v => v + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</button></p>
      : !vat ? <p role="status" className="text-xs text-slate-500">{isAr ? 'جارٍ تحميل إعداد الضريبة…' : 'Loading tax settings…'}</p>
      : amounts ? <p className="text-sm text-slate-600">{isAr ? 'الصافي' : 'Net'} {fmt(amounts.net)} · {isAr ? 'الضريبة' : 'VAT'} {fmt(amounts.vat)} · <strong>{isAr ? 'إجمالي الفرد' : 'Person total'} {fmt(amounts.total)}</strong>{!vat.isVatRegistered && <span className="block text-xs">{isAr ? 'الوكالة غير مسجلة ضريبيًا؛ لا تضاف ضريبة.' : 'The agency is not VAT registered; no VAT is charged.'}</span>}</p>
      : value && <p role="alert" className="text-sm text-red-700">{isAr ? 'السعر أو معدل الضريبة غير صالح' : 'Invalid price or tax rate'}</p>}
  </div>;
}

export function GroupPriceEditor({ trip, isAr, onSaved }: { trip: { id: string; pricePerPersonHalalas: number; priceIncludesVat: boolean | null }; isAr: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(false), [price, setPrice] = useState(''), [basis, setBasis] = useState('');
  const [ready, setReady] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState('');
  if (!open) return <Button size="sm" variant="outline" onClick={() => { setPrice(String(trip.pricePerPersonHalalas / 100)); setBasis(trip.priceIncludesVat == null ? '' : trip.priceIncludesVat ? 'inclusive' : 'exclusive'); setOpen(true); }}>{isAr ? 'تحديد السعر والضريبة' : 'Set price and VAT'}</Button>;
  return <form className="space-y-3 rounded-xl border p-4" onSubmit={async event => {
    event.preventDefault(); if (!ready || !basis || saving) return;
    if (!window.confirm(isAr ? 'حفظ السعر وطريقة الضريبة؟ الأسعار المثبتة سابقًا للأعضاء لا تتغير.' : 'Save this price basis? Previously fixed member prices remain unchanged.')) return;
    setSaving(true); setError('');
    try { await apiFetch(`/api/group-trips/${trip.id}`, { method: 'PATCH', body: JSON.stringify({ pricePerPersonHalalas: Math.round(Number(price) * 100), priceIncludesVat: basis === 'inclusive' }) }); setOpen(false); onSaved(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setSaving(false); }
  }}>
    <Input label={isAr ? 'سعر الفرد المدخل' : 'Entered per-person price'} type="number" min="0" step="0.01" required value={price} onChange={event => setPrice(event.target.value)} />
    <GroupTaxChoice value={basis} onChange={setBasis} enteredHalalas={Math.round(Number(price) * 100)} isAr={isAr} onReady={setReady} />
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <div className="flex gap-2"><Button type="submit" disabled={!ready || !basis || saving}>{isAr ? 'حفظ السعر' : 'Save price'}</Button><Button type="button" variant="ghost" disabled={saving} onClick={() => setOpen(false)}>{isAr ? 'إلغاء' : 'Cancel'}</Button></div>
  </form>;
}

export function MemberBillingModal({ tripId, agencyId, serviceType, member, isAr, onClose, onIssued }: {
  tripId: string; agencyId: string; serviceType?: string; member: { id: string; nameAr: string; billing: MemberBilling }; isAr: boolean; onClose: () => void; onIssued: () => void;
}) {
  const { createInvoice } = useCreateInvoice();
  const [customer, setCustomer] = useState<CustomerRecord | null>(member.billing.customerId ? { id: member.billing.customerId, nameAr: member.billing.customerName ?? '', phone: '' } : null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const total = member.billing.totalHalalas ?? 0;
  return <div className="fixed inset-0 z-50 flex items-center justify-center p-4"><div className="absolute inset-0 bg-black/40" /><Card className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto">
    <CardHeader><CardTitle>{isAr ? 'فاتورة عضو المجموعة' : 'Group member invoice'} · {member.nameAr}</CardTitle></CardHeader>
    {serviceType && <p className="mb-3">{isAr ? 'تصنيف المجموعة: ' : 'Group classification: '}{bookingServiceName({serviceType: serviceType === 'other' ? 'group_trip' : serviceType},isAr)}</p>}
    <p className="mb-3 font-semibold">{isAr ? 'إجمالي الفاتورة' : 'Invoice total'}: {formatCurrency(total, isAr ? 'ar-SA' : 'en-SA')}</p>
    {customer ? <div className="mb-3 flex flex-wrap gap-3"><span>{customer.nameAr}</span>{!member.billing.bookingId && <button type="button" className="underline" onClick={() => setCustomer(null)}>{isAr ? 'تغيير العميل' : 'Change customer'}</button>}</div>
      : <CustomerSearch agencyId={agencyId} onSelect={setCustomer} allowCreate={false} searchPath={`/api/group-trips/${tripId}/billing-customers`} />}
    {error && <p role="alert" className="my-3 text-sm text-red-700">{error}</p>}
    <div className="mt-4 flex flex-wrap gap-2"><Button disabled={!customer || busy || total <= 0} onClick={async () => {
      if (!customer || !window.confirm(isAr ? `إصدار فاتورة العضو بإجمالي ${formatCurrency(total, 'ar-SA')} للعميل ${customer.nameAr}؟` : `Issue this member invoice for ${formatCurrency(total, 'en-SA')} to ${customer.nameAr}?`)) return;
      setBusy(true); setError('');
      try {
        const link = await apiFetch<{ bookingId: string; totalHalalas: number; invoiceId: string | null }>(`/api/group-trips/${tripId}/members/${member.id}/billing`, { method: 'POST', body: JSON.stringify({ customerId: customer.id, expectedTotalHalalas: total, expectedServiceType: serviceType }) });
        if (!link.invoiceId) await createInvoice(link.bookingId, agencyId, link.totalHalalas);
        onIssued(); onClose();
      } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
    }}>{isAr ? 'إصدار فاتورة العضو' : 'Issue member invoice'}</Button><Button variant="ghost" disabled={busy} onClick={onClose}>{isAr ? 'إغلاق' : 'Close'}</Button></div>
  </Card></div>;
}
