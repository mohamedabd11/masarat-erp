'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Select } from '@/components/ui/Select';

type Account = { id: string; type: string; currency: string; isActive: boolean; nameAr: string; nameEn?: string };

// Server revalidates this choice under lock. Do not silently pick the first
// bank in a list or retain a bank when switching to card settlement.
export function useTreasuryAccount(method: string, isAr: boolean, control?: { value: string; change: (id: string) => void }) {
  const [rows, setRows] = useState<Account[]>([]);
  const [local, setLocal] = useState('');
  const selected = control?.value ?? local;
  const setSelected = control?.change ?? setLocal;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    apiFetch<{accounts:Account[]}>('/api/banking/accounts')
      .then(result => { if (!disposed) setRows(result.accounts); })
      .catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; };
  }, []);
  const cash = method === 'cash';
  const visible = cash || method === 'bank_transfer' || method === 'check';
  const matches = rows.filter(r => cash ? ['cash','petty_cash'].includes(r.type) : r.type === 'bank');
  const choices = matches.filter(r => r.isActive && r.currency === 'SAR');
  const value = choices.length === 1 ? choices[0]!.id : choices.some(r=>r.id===selected) ? selected : '';
  const label = cash ? (isAr ? 'الصندوق' : 'Cash account') : (isAr ? 'الحساب البنكي' : 'Bank account');
  const field = !visible ? null : failed ? (
    <p role="alert" className="text-sm text-red-600">{isAr ? 'تعذر تحميل الحسابات' : 'Unable to load accounts'}</p>
  ) : matches.length === 0 ? null : (
    <Select required label={label} value={value} onChange={e => setSelected(e.target.value)}
      options={[{ value: '', label: isAr ? 'اختر حسابًا نشطًا بالريال' : 'Select an active SAR account' },
        ...choices.map(a => ({ value: a.id, label: isAr ? a.nameAr : a.nameEn || a.nameAr }))]} />
  );
  return { field, bankAccountId: visible && value ? value : undefined };
}
