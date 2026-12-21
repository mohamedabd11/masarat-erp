'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';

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
    <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
      {label}
      <select required className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:bg-slate-900"
        value={value} onChange={e => setSelected(e.target.value)}>
        <option value="">{isAr ? 'اختر حسابًا نشطًا بالريال' : 'Select an active SAR account'}</option>
        {choices.map(a => <option key={a.id} value={a.id}>{isAr ? a.nameAr : a.nameEn || a.nameAr}</option>)}
      </select>
    </label>
  );
  return { field, bankAccountId: visible && value ? value : undefined };
}
