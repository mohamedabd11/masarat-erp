'use client';

import { useTreasuryAccount } from '@/components/banking/useTreasuryAccount';

import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import { todayIsoDate } from '@/lib/report-dates';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { MobileList, MobileListItem, MobileItemHeader, MobileItemFooter } from '@/components/ui/MobileList';
import { formatCurrency, formatDate } from '@/lib/utils';
import { cn } from '@/lib/utils';
import {
  Landmark, Plus, Search, X, ChevronDown,
  TrendingUp, TrendingDown, Clock, AlertCircle,
} from 'lucide-react';

// ─── Types ─────────────────────────────────────────────────────────────────────

type ChequeDirection = 'incoming' | 'outgoing';
type ChequeStatus = 'pending' | 'cleared' | 'bounced' | 'cancelled' | 'deposited';
type Target = { id: string; customerId?: string | null; number?: string; name: string; amount: number };
type FilterTab = 'all' | 'incoming' | 'outgoing' | 'pending' | 'bounced' | 'overdue';

interface ChequeDoc {
  id: string;
  agencyId: string;
  relatedId?: string | null;
  type: ChequeDirection; // 'incoming' | 'outgoing' — maps to DB 'type' column
  chequeNumber: string;
  bankName: string | null;
  amountHalalas: number; // halalas
  issueDate: string | null;
  dueDate: string | null;
  payerName: string | null;
  payeeName: string | null;
  status: ChequeStatus;
  notes: string | null;
  createdAt: string;
  // UI-only convenience aliases populated below
  direction: ChequeDirection;
  amount: number;
  partyName: string;
  purpose: string;
  chequeDate: string | null;
}

// ─── Constants ─────────────────────────────────────────────────────────────────

const SAUDI_BANKS = [
  'الراجحي',
  'الأهلي (SNB)',
  'الرياض',
  'البلاد',
  'الإنماء',
  'العربي',
  'سامبا',
  'الجزيرة',
  'البنك السعودي الفرنسي',
  'الخليج',
  'الاستثمار',
  'الأول',
];

const STATUS_CONFIG: Record<ChequeStatus, { ar: string; en: string; className: string }> = {
  pending:   { ar: 'معلق',   en: 'Pending',   className: 'bg-amber-100 text-amber-800 border-amber-200' },
  cleared:   { ar: 'تمت التسوية', en: 'Cleared',   className: 'bg-emerald-100 text-emerald-800 border-emerald-200' },
  bounced:   { ar: 'مرتجع', en: 'Bounced',   className: 'bg-red-100 text-red-800 border-red-200' },
  deposited: { ar: 'مودع',  en: 'Deposited', className: 'bg-blue-100 text-blue-800 border-blue-200' },
  cancelled: { ar: 'ملغى',  en: 'Cancelled', className: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const FILTER_TABS: { key: FilterTab; ar: string; en: string }[] = [
  { key: 'all',      ar: 'الكل',    en: 'All' },
  { key: 'incoming', ar: 'الواردة', en: 'Incoming' },
  { key: 'outgoing', ar: 'الصادرة', en: 'Outgoing' },
  { key: 'overdue', ar: 'متأخرة', en: 'Overdue' },
  { key: 'pending',  ar: 'معلقة',   en: 'Pending' },
  { key: 'bounced',  ar: 'مرتجعة',  en: 'Bounced' },
];

// ─── Status Badge ──────────────────────────────────────────────────────────────

function StatusBadge({
  cheque,
  isAr,
  onStatusChange,
}: {
  cheque: ChequeDoc;
  isAr: boolean;
  onStatusChange: (id: string, status: ChequeStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cfg = STATUS_CONFIG[cheque.status];
  const { user } = useAuth();
  const isSettled = cheque.status === 'cleared';
  const canReverse = ['owner','admin'].includes(String(user?.claims?.role));

  const allowReturn = isSettled && canReverse && cheque.relatedId === 'cq-' + cheque.id;

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  return (
    <div ref={ref} className="relative inline-block">
      <button
        disabled={!['pending', 'deposited'].includes(cheque.status) && !allowReturn}
        onClick={() => setOpen(p => !p)}
        className={cn(
          'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border cursor-pointer transition-opacity hover:opacity-80',
          cfg.className,
        )}
      >
        {isAr ? cfg.ar : cfg.en}
        <ChevronDown size={10} />
      </button>
      {open && (
        <div className="absolute z-50 top-full mt-1 start-0 bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden min-w-[110px]">
          {((allowReturn ? ['bounced'] : [
            ...(cheque.type === 'incoming' && cheque.status === 'pending' ? ['deposited'] : []),
            'cleared', ...(canReverse ? ['bounced','cancelled'] : []),
          ]) as ChequeStatus[]).map(s => (
            <button
              key={s}
              onClick={() => { onStatusChange(cheque.id, s); setOpen(false); }}
              className={cn(
                'w-full text-start px-3 py-1.5 text-xs font-medium hover:bg-slate-50 transition-colors',
                cheque.status === s ? 'text-brand-600 bg-brand-50' : 'text-slate-700',
              )}
            >
              {isAr ? STATUS_CONFIG[s].ar : STATUS_CONFIG[s].en}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Add Form ──────────────────────────────────────────────────────────────────

interface FormState {
  bankAccountId?: string;
  direction: ChequeDirection;
  chequeNumber: string;
  bankName: string;
  amount: string;
  chequeDate: string;
  dueDate: string;
  target?: Target;
  allocations?: {invoiceId: string; amountHalalas: number}[];
  notes: string;
}

const EMPTY_FORM: FormState = {
  direction: 'incoming',
  chequeNumber: '',
  bankName: '',
  amount: '',
  chequeDate: '',
  dueDate: '',
  notes: '',
};

function AddChequeForm({
  isAr,
  onSave,
  onCancel,
  saving,
  error,
}: {
  isAr: boolean;
  onSave: (form: FormState) => void;
  onCancel: () => void;
  saving: boolean;
  error: string;
}) {
  const treasury = useTreasuryAccount('bank_transfer', isAr);
  const [form, setForm] = useState<FormState>(() => ({ ...EMPTY_FORM, chequeDate: todayIsoDate(), dueDate: todayIsoDate() }));

  const [search, setSearch] = useState({ query: '' });
  const [result, setResult] = useState<{ search: typeof search; direction: ChequeDirection; targets: Target[] | null }>();
  const current = result?.search === search && result.direction === form.direction ? result : undefined;
  const targets = current?.targets ?? [];
  const fetching = !current;
  const failed = current?.targets === null;
  const incoming = form.direction === 'incoming';
  const maxAmount = form.target && (incoming || form.target.amount > 0) ? form.target.amount / 100 : undefined;
  const [parts, setParts] = useState<{ target: Target; value: string }[]>([]);
  const split = parts.length > 0;
  const halalas = (value: string) => Math.round(Number(value) * 100);
  const remaining = halalas(form.amount) - parts.reduce((n,p) => n + halalas(p.value), 0);
  const valid = split ? remaining === 0 && parts.every(p =>
    halalas(p.value) > 0 && halalas(p.value) <= p.target.amount) : !!form.target;
  const choices = !split ? targets : targets.filter(t =>
    t.customerId === parts[0]?.target.customerId && !parts.some(p => p.target.id === t.id));

  function appendTarget(target: Target) {
    const value = Math.min(target.amount, Math.max(remaining, 0));
    setParts(previous => [...previous, { target, value: value ? (value / 100).toFixed(2) : '' }]);
    setSearch({ query: '' });
    setForm(prev => ({ ...prev, target: undefined }));
  }
  const label = incoming ? (isAr ? 'فاتورة العميل' : 'Customer invoice') : (isAr ? 'المورد' : 'Supplier');

  useEffect(() => {
    const controller = new AbortController();
    const direction = form.direction;
    const timer = setTimeout(() => {
      apiFetch<{ targets: Target[] }>('/api/cheques?targets=' + direction + '&q=' + encodeURIComponent(search.query), { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setResult({ search, direction, targets: data.targets }); })
        .catch(() => { if (!controller.signal.aborted) setResult({ search, direction, targets: null }); });
    }, 200);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [search, form.direction]);

  function set(field: Exclude<keyof FormState, 'target'>, value: string) {
    setForm(prev => ({ ...prev, [field]: value }));
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || fetching || failed) return;
    onSave({ ...form, bankAccountId: treasury.bankAccountId, target: split ? parts[0]?.target : form.target,
      allocations: split ? parts.map(p => ({invoiceId:p.target.id, amountHalalas:halalas(p.value)})) : undefined });
  }

  const labelCls = 'block text-xs font-medium text-slate-600 mb-1';
  const inputCls =
    'w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white';

  return (
    <Card className="border-brand-200 bg-brand-50/30">
      <CardHeader>
        <CardTitle>{isAr ? 'إضافة شيك جديد' : 'Add New Cheque'}</CardTitle>
        <button
          onClick={onCancel}
          className="p-1 rounded text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
        >
          <X size={16} />
        </button>
      </CardHeader>

      <form onSubmit={handleSubmit} className="space-y-4">
        {treasury.field}
        {/* Direction */}
        <div>
          <label className={labelCls}>{isAr ? 'الاتجاه' : 'Direction'}</label>
          <div className="flex gap-4">
            {(['incoming', 'outgoing'] as const).map(d => (
              <label key={d} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="direction"
                  value={d}
                  checked={form.direction === d}
                  onChange={() => {
                    setParts([]);
                    setSearch({ query: '' });
                    setForm(prev => ({ ...prev, direction: d, target: undefined }));
                  }}
                  className="accent-brand-600 w-4 h-4"
                />
                <span className="text-sm font-medium text-slate-700">
                  {d === 'incoming' ? (isAr ? 'وارد' : 'Incoming') : (isAr ? 'صادر' : 'Outgoing')}
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* Cheque Number */}
          <div>
            <label className={labelCls}>{isAr ? 'رقم الشيك' : 'Cheque Number'} *</label>
            <input
              required
              type="text"
              value={form.chequeNumber}
              onChange={e => set('chequeNumber', e.target.value)}
              className={inputCls}
              dir="ltr"
            />
          </div>

          {/* Issuing bank of an incoming cheque. Outgoing uses the selected account. */}
          {incoming && <div>
            <label htmlFor="issuing-bank" className={labelCls}>{isAr ? 'البنك المُصدر للشيك' : 'Issuing bank'} *</label>
            <input
              id="issuing-bank"
              list="cheque-bank-options"
              required
              value={form.bankName}
              onChange={e => set('bankName', e.target.value)}
              className={inputCls}
            />
            <datalist id="cheque-bank-options">{SAUDI_BANKS.map(bank => <option key={bank} value={bank} />)}</datalist>
          </div>}

          {/* Amount */}
          <div>
            <label className={labelCls}>{isAr ? 'المبلغ (ريال)' : 'Amount (SAR)'} *</label>
            <input
              required
              type="number"
              min="0.01"
              step="0.01"
              max={maxAmount}
              value={form.amount}
              onChange={e => set('amount', e.target.value)}
              className={inputCls}
              dir="ltr"
            />
          </div>

          {/* Cheque Date */}
          <div>
            <label className={labelCls}>{isAr ? 'تاريخ الشيك' : 'Cheque Date'} *</label>
            <input
              required
              type="date"
              max={todayIsoDate()}
              value={form.chequeDate}
              onChange={e => set('chequeDate', e.target.value)}
              className={inputCls}
              dir="ltr"
            />
          </div>

          {/* Due Date */}
          <div>
            <label className={labelCls}>{isAr ? 'تاريخ الاستحقاق' : 'Due Date'} *</label>
            <input
              required
              type="date"
              min={form.chequeDate}
              value={form.dueDate}
              onChange={e => set('dueDate', e.target.value)}
              className={inputCls}
              dir="ltr"
            />
          </div>

          <div className="sm:col-span-2 min-w-0 space-y-2">
            <label htmlFor="cheque-search" className={labelCls}>{isAr ? 'بحث' : 'Search'}</label>
            <input id="cheque-search" type="search" className={inputCls} value={search.query} maxLength={80}
              placeholder={incoming ? (isAr ? 'رقم الفاتورة أو اسم العميل' : 'Invoice number or customer name')
                : (isAr ? 'اسم المورد أو معرّفه' : 'Supplier name or ID')}
              onChange={e => {
                setSearch({ query: e.target.value });
                setForm(prev => ({ ...prev, target: undefined }));
              }} />
            <label className={labelCls} htmlFor="cheque-target">{label}</label>
            <select id="cheque-target" required={!split} className={inputCls} disabled={fetching || failed || parts.length >= 50}
              value={form.target?.id ?? ''} onChange={e => {
                const target = choices.find(row => row.id === e.target.value);
                if (split && target) { appendTarget(target); return; }
                setForm(prev => ({ ...prev, target }));
              }}>
              <option value="">{fetching ? (isAr ? 'جارٍ البحث…' : 'Searching…')
                : failed ? (isAr ? 'تعذر التحميل' : 'Unable to load')
                : choices.length ? (split ? (isAr ? 'أضف فاتورة أخرى' : 'Add another invoice') : (isAr ? 'اختر من القائمة' : 'Select an item'))
                : split ? (isAr ? 'لا توجد فواتير أخرى ضمن النتائج' : 'No other invoices in these results')
                : incoming ? (isAr ? 'لا توجد ذمم مطابقة' : 'No matching outstanding balances')
                : (isAr ? 'لا يوجد موردون مطابقون' : 'No matching suppliers')}</option>
              {choices.map(row => <option key={row.id} value={row.id}>
                {row.number ? `${row.number} · ` : ''}{row.name} · {!incoming && row.amount <= 0 ? (isAr ? 'دفعة مقدمة' : 'Advance') : formatCurrency(row.amount, isAr ? 'ar-SA' : 'en-SA')}
              </option>)}
            </select>
            {targets.length === 50 && <p className="text-xs">{isAr ? 'تظهر أول 50 نتيجة. ضيّق نطاق البحث.' : 'First 50 results. Refine your search.'}</p>}
            {form.target && <p className="text-sm font-medium text-slate-700">
              {form.target.name} · {!incoming && form.target.amount <= 0 ? (isAr ? 'سيُسجّل الشيك دفعة مقدمة للمورد' : 'The cheque will be recorded as a supplier advance') : `${isAr ? 'المستحق' : 'Outstanding'} ${formatCurrency(form.target.amount, isAr ? 'ar-SA' : 'en-SA')}`}
            </p>}
            {incoming && form.target?.customerId && !split && (
              <Button type="button" variant="secondary" onClick={() => form.target && appendTarget(form.target)}>
                {isAr ? 'توزيع على عدة فواتير' : 'Split across invoices'}
              </Button>
            )}
            {split && <div className="rounded-lg border border-slate-200 p-3 space-y-3">
              <p className="text-sm font-semibold break-words">{parts[0]?.target.name}</p>
              {parts.map(({target, value},i) => (
                <div key={target.id} className="flex gap-2 items-end">
                  <label className="block min-w-0 flex-1 text-xs text-slate-700 break-words">
                    {target.number} · {isAr ? 'المستحق' : 'Due'} {formatCurrency(target.amount, isAr?'ar-SA':'en-SA')}
                    <input type="number" dir="ltr" step="0.01" min="0.01" max={target.amount/100}
                      aria-label={target.number} required value={value} className={inputCls}
                      onChange={e => {
                        const next = e.target.value;
                        setParts(prev => prev.map((p,j) => i===j ? {...p,value:next} : p));
                      }} />
                  </label>
                  <button type="button" className="p-2 text-red-700" aria-label={(isAr?'إزالة ':'Remove ')+target.number}
                    onClick={() => setParts(prev => prev.filter(p => p.target.id !== target.id))}><X size={18}/></button>
                </div>
              ))}
              <p aria-live="polite" className={cn('text-sm font-medium',remaining ? 'text-amber-800':'text-emerald-700')}>
                {remaining < 0 ? (isAr?'زيادة التوزيع':'Overallocated') : (isAr?'المتبقي للتوزيع':'Unallocated')}
                {' '}{formatCurrency(Math.abs(remaining),isAr?'ar-SA':'en-SA')}
              </p>
            </div>}
            <p className="text-xs text-slate-600">{incoming
              ? (isAr ? 'يُخصم المبلغ من الفواتير المحددة الآن ويُضاف للبنك عند التحصيل.' : 'Selected balances decrease now. The bank balance increases on clearance.')
              : (isAr ? 'يُخصم المبلغ من رصيد المورد والبنك عند الإصدار.' : 'Both the payable and the bank balance decrease on issue.')}</p>
          </div>
        </div>

        {/* Notes */}
        <div>
          <label className={labelCls}>{isAr ? 'ملاحظات' : 'Notes'}</label>
          <textarea
            value={form.notes}
            onChange={e => set('notes', e.target.value)}
            rows={2}
            className={cn(inputCls, 'resize-none')}
          />
        </div>

        {/* Actions */}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex items-center justify-end gap-3 pt-2 border-t border-surface-border">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={saving}>
            {isAr ? 'إلغاء' : 'Cancel'}
          </Button>
          <Button type="submit" disabled={fetching || !valid || failed} loading={saving}>
            {saving ? (isAr ? 'جارٍ الحفظ...' : 'Saving...') : (isAr ? 'حفظ الشيك' : 'Save Cheque')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ─── Main Component ────────────────────────────────────────────────────────────

export function ChequesClient({ locale }: { locale: string }) {
  const isAr = locale === 'ar';
  const { user } = useAuth();

  const [cheques, setCheques] = useState<ChequeDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [search, setSearch] = useState(() => typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('q') || '').slice(0, 100));
  const [returning, setReturning] = useState<ChequeDoc | null>(null);
  const [reason, setReason] = useState('');
  const [writeError, setWriteError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);

  const agencyId = (user?.agencyId as string | undefined) ?? null;
  const [tick, setTick] = useState(0);

  // Load cheques from REST API
  useEffect(() => {
    if (!agencyId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    apiFetch<{ cheques: ChequeDoc[] }>('/api/cheques')
      .then(data => {
        const docs = data.cheques
          .map(d => ({
            ...d,
            direction: d.type,
            amount: d.amountHalalas,
            partyName: (d.type === 'incoming' ? d.payerName : d.payeeName) ?? '',
            purpose: d.notes ?? '',
            chequeDate: d.issueDate,
          }))
          .sort((a, b) => {
            const aDate = a.dueDate ? new Date(a.dueDate).getTime() : 0;
            const bDate = b.dueDate ? new Date(b.dueDate).getTime() : 0;
            return aDate - bDate;
          });
        setCheques(docs);
        setLoading(false);
      })
      .catch(err => {
        setError(err.message ?? 'خطأ في التحميل');
        setLoading(false);
      });
  }, [agencyId, tick]);

  // Filter cheques
  const filtered = cheques.filter(c => {
    const matchFilter =
      filter === 'all' ||
      (filter === 'incoming' && c.direction === 'incoming') ||
      (filter === 'outgoing' && c.direction === 'outgoing') ||
      (filter === 'pending' && c.status === 'pending') ||
      (filter === 'bounced' && c.status === 'bounced') ||
      (filter === 'overdue' && ['pending', 'deposited'].includes(c.status) && !!c.dueDate && c.dueDate < todayIsoDate());

    const searchLower = search.toLowerCase();
    const matchSearch =
      !search ||
      c.chequeNumber.toLowerCase().includes(searchLower) ||
      c.partyName.toLowerCase().includes(searchLower) ||
      (c.dueDate || '').includes(searchLower);

    return matchFilter && matchSearch;
  });

  // KPI calculations
  const totalIncoming = cheques
    .filter(c => c.direction === 'incoming')
    .reduce((s, c) => s + c.amount, 0);
  const totalOutgoing = cheques
    .filter(c => c.direction === 'outgoing')
    .reduce((s, c) => s + c.amount, 0);
  const pendingCount = cheques.filter(c => c.status === 'pending').length;
  const bouncedCount = cheques.filter(c => c.status === 'bounced').length;

  const localeStr = isAr ? 'ar-SA' : 'en-SA';

  // Save cheque
  async function handleSave(form: FormState) {
    if (!agencyId) return;
    setWriteError('');
    setSaving(true);
    try {
      const amountHalalas = Math.round(parseFloat(form.amount) * 100);
      await apiFetch('/api/cheques', {
        method: 'POST',
        body: JSON.stringify({
          type: form.direction,
          chequeNumber: form.chequeNumber,
          bankName: form.bankName,
          bankAccountId: form.bankAccountId,
          amountHalalas,
          issueDate: form.chequeDate || null,
          dueDate: form.dueDate || null,
          ...(form.direction === 'incoming'
            ? { invoiceId: form.allocations ? undefined : form.target?.id, allocations: form.allocations, customerId: form.target?.customerId ?? undefined }
            : { supplierId: form.target?.id, supplierAdvance: (form.target?.amount ?? 1) <= 0 }),
          notes: form.notes || null,
          status: 'pending',
        }),
      });
      setShowForm(false);
      setTick(t => t + 1);
    } catch (err) {
      setWriteError(err instanceof Error ? err.message : (isAr ? 'تعذر الحفظ' : 'Unable to save'));
    } finally {
      setSaving(false);
    }
  }

  // Change status
  async function handleStatusChange(chequeId: string, newStatus: ChequeStatus, returnReason?: string) {
    setWriteError('');
    const row = cheques.find(c => c.id === chequeId);
    if (newStatus === 'bounced' && row?.status === 'cleared' && !returnReason) {
      setReason('');
      setReturning(row);
      return;
    }
    setSaving(true);
    try {
      await apiFetch(`/api/cheques/${chequeId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: newStatus, reason: returnReason }),
      });
      setReturning(null);
      setTick(t => t + 1);
    } catch (err) {
      setWriteError(err instanceof Error ? err.message : (isAr ? 'تعذر الحفظ' : 'Unable to save'));
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error) {
    return <div className="py-8 text-center text-sm text-red-600">{error}</div>;
  }

  return (
    <div className="space-y-6">
      {returning && (
        <dialog ref={node => { if (node && !node.open) node.showModal(); }}
          onCancel={e=>{e.preventDefault(); if (!saving) setReturning(null);}} aria-labelledby="return-title"  className="fixed inset-0 z-[60] m-auto w-[92%] max-w-md rounded-xl p-5 shadow-xl">
          <form className="space-y-4" onSubmit={e => {
            e.preventDefault();
            if (reason.trim()) void handleStatusChange(returning.id,'bounced',reason.trim());
          }}>
            <h2 id="return-title" className="font-bold">{isAr ? 'ارتجاع بعد التسوية' : 'Return after clearance'}</h2>
            <p className="text-sm break-words">{returning.chequeNumber} · {returning.partyName} · {formatCurrency(returning.amount, localeStr)}</p>
            <p className="text-sm">{isAr ? 'سيُعكس أثر الشيك على البنك والذمة بقيد جديد اليوم.' :
              'A new entry dated today will reverse the bank movement and the settlement.'}</p>
            <label className="block text-sm">{isAr ? 'سبب الارتجاع' : 'Return reason'}
              <textarea required maxLength={250} value={reason} onChange={e=>setReason(e.target.value)}
                className="mt-1 block w-full rounded-lg border p-2" />
            </label>
            {writeError && <p role="alert" className="text-red-700">{writeError}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!reason.trim() || saving}>{isAr?'تأكيد الارتجاع':'Confirm return'}</Button>
              <Button type="button" variant="secondary" disabled={saving} onClick={()=>setReturning(null)}>{isAr?'إغلاق':'Close'}</Button>
            </div>
          </form>
        </dialog>
      )}
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <Landmark size={22} className="text-brand-600" />
            {isAr ? 'الشيكات' : 'Cheques'}
          </h1>
          <p className="text-slate-500 text-sm mt-0.5">
            {isAr ? 'إدارة الشيكات الواردة والصادرة' : 'Manage incoming and outgoing cheques'}
          </p>
        </div>
        <Button onClick={() => setShowForm(v => !v)}>
          <Plus size={16} />
          {isAr ? 'شيك جديد' : 'New Cheque'}
        </Button>
      </div>

      {/* ── Add Form ───────────────────────────────────────────────────────── */}
      {writeError && !showForm && !returning && <p role="alert" className="text-sm text-red-600">{writeError}</p>}
      {showForm && (
        <AddChequeForm
          isAr={isAr}
          onSave={handleSave}
          onCancel={() => setShowForm(false)}
          saving={saving}
          error={writeError}
        />
      )}

      <Card><p className="text-sm">{isAr ? 'المرشح الحالي: ' : 'Current selection: '}{filtered.length} · {isAr ? 'القيمة: ' : 'Value: '}{formatCurrency(filtered.reduce((sum, row) => sum + row.amount, 0), localeStr)} · {isAr ? 'المعلق الوارد (جميع السجلات): ' : 'Pending incoming (all records): '}{formatCurrency(cheques.filter(row => row.direction === 'incoming' && ['pending', 'deposited'].includes(row.status)).reduce((sum, row) => sum + row.amount, 0), localeStr)} · {isAr ? 'المتأخر: ' : 'Overdue: '}{cheques.filter(row => ['pending', 'deposited'].includes(row.status) && !!row.dueDate && row.dueDate < todayIsoDate()).length}</p></Card>
      {/* ── KPI Cards ──────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {/* Incoming */}
        <Card className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl flex-shrink-0 bg-emerald-50">
            <TrendingUp size={18} className="text-emerald-600" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-slate-500 truncate">{isAr ? 'الواردة — تاريخي لجميع السجلات' : 'Incoming — all historical records'}</p>
            <p className="text-base font-bold text-slate-900 tabular-nums [overflow-wrap:anywhere]">{formatCurrency(totalIncoming, localeStr)}</p>
          </div>
        </Card>

        {/* Outgoing */}
        <Card className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl flex-shrink-0 bg-brand-50">
            <TrendingDown size={18} className="text-brand-600" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-slate-500 truncate">{isAr ? 'الصادرة — تاريخي لجميع السجلات' : 'Outgoing — all historical records'}</p>
            <p className="text-base font-bold text-slate-900 tabular-nums [overflow-wrap:anywhere]">{formatCurrency(totalOutgoing, localeStr)}</p>
          </div>
        </Card>

        {/* Pending */}
        <Card className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl flex-shrink-0 bg-amber-50">
            <Clock size={18} className="text-amber-600" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-slate-500 truncate">{isAr ? 'معلقة' : 'Pending'}</p>
            <p className="text-2xl font-bold text-slate-900">{pendingCount}</p>
          </div>
        </Card>

        {/* Bounced */}
        <Card className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl flex-shrink-0 bg-red-50">
            <AlertCircle size={18} className="text-red-600" />
          </div>
          <div className="min-w-0">
            <p className="text-xs text-slate-500 truncate">{isAr ? 'مرتجعة' : 'Bounced'}</p>
            <p className={cn('text-2xl font-bold', bouncedCount > 0 ? 'text-red-600' : 'text-slate-900')}>
              {bouncedCount}
            </p>
          </div>
        </Card>
      </div>

      {/* ── Filter + Search ────────────────────────────────────────────────── */}
      <Card padding="sm">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex gap-2 flex-wrap">
            {FILTER_TABS.map(f => (
              <button
                key={f.key}
                onClick={() => setFilter(f.key)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-sm font-medium transition-colors',
                  filter === f.key
                    ? 'bg-brand-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                )}
              >
                {isAr ? f.ar : f.en}
              </button>
            ))}
          </div>
          <div className="flex-1 relative min-w-[160px]">
            <Search
              size={15}
              className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
            />
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={isAr ? 'رقم الشيك أو اسم الجهة...' : 'Cheque number or party name...'}
              className="w-full rounded-lg border border-slate-200 bg-white ps-9 pe-4 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
        </div>
      </Card>

      {/* ── Table ──────────────────────────────────────────────────────────── */}
      {filtered.length === 0 ? (
        <EmptyState
          icon={<Landmark size={48} />}
          title={isAr ? 'لا توجد شيكات' : 'No cheques found'}
          description={
            isAr
              ? 'أضف شيكاً جديداً أو غيّر الفلتر'
              : 'Add a new cheque or change the filter'
          }
          action={{ label: isAr ? 'إضافة شيك' : 'Add Cheque', onClick: () => setShowForm(true) }}
        />
      ) : (
        <Card padding="none">
          {/* Mobile cards */}
          <MobileList>
            {filtered.map(cheque => {
              const isIncoming = cheque.direction === 'incoming';
              return (
                <MobileListItem key={cheque.id}>
                  <MobileItemHeader>
                    <span className="text-sm font-mono font-semibold text-slate-900">{cheque.chequeNumber}</span>
                    <span className={cn('text-sm font-bold tabular-nums', isIncoming ? 'text-emerald-700' : 'text-brand-700')}>
                      {formatCurrency(cheque.amount, localeStr)}
                    </span>
                  </MobileItemHeader>
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-900 truncate">{cheque.partyName || '—'}</p>
                    <span className="text-xs text-slate-400 flex-shrink-0">{cheque.bankName}</span>
                  </div>
                  <MobileItemFooter>
                    <span className="inline-flex items-center gap-2">
                      <span className={cn('inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border',
                        isIncoming ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-brand-50 text-brand-700 border-brand-200')}>
                        {isIncoming ? (isAr ? 'وارد' : 'Incoming') : (isAr ? 'صادر' : 'Outgoing')}
                      </span>
                      {['pending', 'deposited'].includes(cheque.status) && !!cheque.dueDate && cheque.dueDate < todayIsoDate() && <span className="text-xs font-semibold text-red-700">{isAr ? 'متأخر' : 'Overdue'}</span>}
                      {cheque.dueDate && <span className="text-xs text-slate-400">{isAr ? 'استحقاق ' : 'Due '}{formatDate(cheque.dueDate, localeStr)}</span>}
                    </span>
                    <StatusBadge cheque={cheque} isAr={isAr} onStatusChange={handleStatusChange} />
                  </MobileItemFooter>
                </MobileListItem>
              );
            })}
          </MobileList>

          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-surface-border bg-slate-50/50">
                  {[
                    { ar: 'رقم الشيك', en: 'Cheque #' },
                    { ar: 'الجهة', en: 'Party' },
                    { ar: 'البنك', en: 'Bank' },
                    { ar: 'المبلغ', en: 'Amount' },
                    { ar: 'تاريخ الشيك', en: 'Cheque Date' },
                    { ar: 'تاريخ الاستحقاق', en: 'Due Date' },
                    { ar: 'الاتجاه', en: 'Direction' },
                    { ar: 'الحالة', en: 'Status' },
                  ].map(col => (
                    <th
                      key={col.en}
                      className="text-start px-4 py-3.5 text-xs font-semibold text-slate-500 uppercase tracking-wider first:ps-6 last:pe-6 whitespace-nowrap"
                    >
                      {isAr ? col.ar : col.en}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border">
                {filtered.map(cheque => {
                  const isIncoming = cheque.direction === 'incoming';
                  return (
                    <tr key={cheque.id} className="hover:bg-slate-50/50 transition-colors">
                      {/* Cheque Number */}
                      <td className="ps-6 pe-4 py-4">
                        <span className="text-sm font-mono font-semibold text-slate-900">
                          {cheque.chequeNumber}
                        </span>
                      </td>

                      {/* Party */}
                      <td className="px-4 py-4">
                        <p className="text-sm font-medium text-slate-900">{cheque.partyName}</p>
                        {cheque.purpose && cheque.purpose.trim() !== cheque.partyName.trim() && (
                          <p className="text-xs text-slate-400 mt-0.5 truncate max-w-[150px]">{cheque.purpose}</p>
                        )}
                      </td>

                      {/* Bank */}
                      <td className="px-4 py-4">
                        <span className="text-sm text-slate-700">{cheque.bankName}</span>
                      </td>

                      {/* Amount */}
                      <td className="px-4 py-4">
                        <span
                          className={cn(
                            'text-sm font-semibold',
                            isIncoming ? 'text-emerald-700' : 'text-brand-700',
                          )}
                        >
                          {formatCurrency(cheque.amount, localeStr)}
                        </span>
                      </td>

                      {/* Cheque Date */}
                      <td className="px-4 py-4">
                        <span className="text-sm text-slate-600">
                          {cheque.chequeDate ? formatDate(cheque.chequeDate, localeStr) : '—'}
                        </span>
                      </td>

                      {/* Due Date */}
                      <td className="px-4 py-4">
                        <span className="text-sm text-slate-600">
                          {cheque.dueDate ? formatDate(cheque.dueDate, localeStr) : '—'}
                          {['pending', 'deposited'].includes(cheque.status) && !!cheque.dueDate && cheque.dueDate < todayIsoDate() && <span className="block text-xs font-semibold text-red-700">{isAr ? 'متأخر' : 'Overdue'}</span>}
                        </span>
                      </td>

                      {/* Direction */}
                      <td className="px-4 py-4">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border',
                            isIncoming
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-brand-50 text-brand-700 border-brand-200',
                          )}
                        >
                          {isIncoming
                            ? (isAr ? 'وارد' : 'Incoming')
                            : (isAr ? 'صادر' : 'Outgoing')}
                        </span>
                      </td>

                      {/* Status */}
                      <td className="px-4 py-4 pe-6">
                        <StatusBadge
                          cheque={cheque}
                          isAr={isAr}
                          onStatusChange={handleStatusChange}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-6 py-3 border-t border-surface-border">
            <span className="text-xs text-slate-400">
              {isAr
                ? `${filtered.length} شيك`
                : `${filtered.length} cheque${filtered.length !== 1 ? 's' : ''}`}
            </span>
          </div>
        </Card>
      )}
    </div>
  );
}
