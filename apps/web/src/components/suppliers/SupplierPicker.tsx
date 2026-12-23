'use client';

import { useEffect, useId, useState } from 'react';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { apiFetch } from '@/lib/api-client';

export type SupplierOption = { id: string; nameAr: string; nameEn?: string | null };

export function SupplierPicker({ isAr, scope, value, onChange, required, disabled, error }: {
  isAr: boolean;
  scope: 'bookings' | 'supplier-payments';
  value: SupplierOption | null;
  onChange: (supplier: SupplierOption | null) => void;
  required?: boolean;
  disabled?: boolean;
  error?: string;
}) {
  const id = useId();
  const [search, setSearch] = useState({ query: '' });
  const [result, setResult] = useState<{ search: typeof search; scope: typeof scope; suppliers: SupplierOption[] | null }>();
  const current = result?.search === search && result.scope === scope ? result : undefined;
  const suppliers = current?.suppliers ?? [];
  const loading = !current;
  const failed = current?.suppliers === null;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      apiFetch<{ suppliers: SupplierOption[] }>(`/api/${scope}/supplier-options?q=${encodeURIComponent(search.query)}`, {
        signal: controller.signal,
      }).then(data => {
        if (!controller.signal.aborted) setResult({ search, scope, suppliers: data.suppliers });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ search, scope, suppliers: null });
      });
    }, 200);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [search, scope]);

  const options = value && !suppliers.some(supplier => supplier.id === value.id) ? [value, ...suppliers] : suppliers;

  return (
    <div className="space-y-2">
      <Input type="search" aria-label={isAr ? 'البحث عن مورد' : 'Search suppliers'}
        placeholder={isAr ? 'ابحث باسم المورد أو معرّفه' : 'Search by supplier name or ID'}
        maxLength={80} disabled={disabled} value={search.query} onChange={event => setSearch({ query: event.target.value })} />
      <Select id={id} label={isAr ? 'المورد' : 'Supplier'} value={value?.id ?? ''} required={required} disabled={disabled}
        options={[{ value: '', label: required ? (isAr ? 'اختر المورد' : 'Select a supplier') : (isAr ? 'بدون مورد' : 'No supplier'), disabled: required },
          ...options.map(supplier => ({ value: supplier.id, label: isAr ? supplier.nameAr : supplier.nameEn || supplier.nameAr }))]}
        onChange={event => onChange(options.find(supplier => supplier.id === event.target.value) ?? null)}
        error={error} />
      <div role="status" className={failed ? 'text-xs text-red-600' : 'text-xs text-slate-500'}>
        {loading ? (isAr ? 'جارٍ تحميل الموردين...' : 'Loading suppliers…')
          : failed ? (isAr ? 'تعذر تحميل الموردين' : 'Could not load suppliers')
          : !suppliers.length ? (isAr ? 'لا يوجد موردون مطابقون' : 'No matching suppliers') : null}
      </div>
    </div>
  );
}
