'use client';

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { formatCurrency } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';

interface Snapshot {
  balances: { code: string; ledgerHalalas: number; booksHalalas: number; differenceHalalas: number }[];
  accounts: { id: string; nameAr: string; nameEn: string | null; type: string; currency: string; isActive: boolean; currentBalanceHalalas: number }[];
}

export function TreasuryLedgerPanel({ isAr, canPost, revision, onPosted }: {
  isAr: boolean; canPost: boolean; revision: number; onPosted: () => void;
}) {
  const [data, setData] = useState<Snapshot | null>(null);
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<'align' | 'fund' | null>(null);
  const [accountId, setAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [success, setSuccess] = useState('');
  const attempt = useRef<{ intent: string; key: string } | null>(null);
  const money = (halalas: number) => formatCurrency(halalas, isAr ? 'ar-SA' : 'en-SA');
  const eligible = data?.accounts.filter(account => account.isActive && account.currency === 'SAR') ?? [];
  const selected = eligible.find(account => account.id === accountId);
  const control = data?.balances.find(item => item.code === (selected?.type === 'bank' ? '1110' : '1100'));

  useEffect(() => {
    const abort = new AbortController();
    setData(null);
    setLoadFailed(false);
    apiFetch<Snapshot>('/api/banking/ledger-alignment', { signal: abort.signal })
      .then(result => { if (!abort.signal.aborted) setData(result); })
      .catch(() => { if (!abort.signal.aborted) setLoadFailed(true); });
    return () => abort.abort();
  }, [reload, revision]);

  function start(next: 'align' | 'fund') {
    setAction(next);
    setError('');
    setSuccess('');
    setAccountId('');
    setAmount('');
    setReference('');
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !control || !action || busy) return;
    const payload = {
      accountId, action, amountHalalas: Math.round(Number(amount) * 100), reference: reference.trim(),
      ...(action === 'align' && { expectedDifferenceHalalas: control.differenceHalalas, expectedBalanceHalalas: selected.currentBalanceHalalas }),
    };
    const intent = JSON.stringify(payload);
    if (attempt.current?.intent !== intent) attempt.current = { intent, key: crypto.randomUUID() };
    setBusy(true);
    setError('');
    try {
      const result = await apiFetch<{ entryNumber: string | null }>('/api/banking/ledger-alignment', {
        method: 'POST', body: JSON.stringify({ ...payload, idempotencyKey: attempt.current.key }),
      });
      setSuccess(result.entryNumber
        ? (isAr ? 'رُحّل التمويل بالقيد ' : 'Funding posted as ') + result.entryNumber
        : (isAr ? 'سُجّل الرصيد المثبت في دفتر الخزينة.' : 'Verified balance allocated to the treasury book.'));
      setAction(null);
      attempt.current = null;
      onPosted();
    } catch (err) {
      setError(err instanceof Error ? err.message : (isAr ? 'تعذّر الحفظ' : 'Could not save'));
    } finally { setBusy(false); }
  }

  return <Card className="space-y-3">
    <h2 className="text-base font-bold">{isAr ? 'مطابقة الخزائن مع الأستاذ العام' : 'Treasury books and general ledger'}</h2>
    {loadFailed ? <Button variant="outline" onClick={() => setReload(value => value + 1)}>
      {isAr ? 'تعذّر تحميل المطابقة. أعد المحاولة' : 'Unable to load balances. Retry'}
    </Button> : !data ? <p role="status" className="text-sm">{isAr ? 'جارٍ تحميل الأرصدة…' : 'Loading balances…'}</p> : <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr>
            {(isAr ? ['الحساب', 'الأستاذ المرحّل', 'دفتر الخزائن', 'الفرق'] : ['Account', 'Posted ledger', 'Treasury books', 'Difference'])
              .map(label => <th key={label} className="p-2 text-start">{label}</th>)}
          </tr></thead>
          <tbody>{data.balances.map(item => <tr key={item.code} className="border-t">
            <th scope="row" className="p-2 text-start">{item.code === '1110' ? (isAr ? 'البنوك' : 'Bank') : (isAr ? 'النقد' : 'Cash')}</th>
            <td className="p-2">{money(item.ledgerHalalas)}</td><td className="p-2">{money(item.booksHalalas)}</td>
            <td className={`p-2 font-semibold ${item.differenceHalalas ? 'text-amber-800' : 'text-emerald-700'}`}>{money(item.differenceHalalas)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {canPost && eligible.length > 0 && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={busy || !data.balances.some(item => item.differenceHalalas)} onClick={() => start('align')}>
          {isAr ? 'إسناد رصيد سابق' : 'Allocate existing balance'}
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => start('fund')}>
          {isAr ? 'إثبات تمويل من المالك' : 'Record owner funding'}
        </Button>
      </div>}
    </>}
    {success && <p role="status" className="text-sm text-emerald-700">{success}</p>}
    {action && data && <form onSubmit={save} className="grid gap-3 rounded-xl border bg-slate-50 p-4 sm:grid-cols-2">
      <p className="text-sm text-slate-700 sm:col-span-2">{action === 'align'
        ? (isAr ? 'أدخل الرصيد المؤكد لهذا الحساب بحسب كشف البنك أو محضر جرد النقد. يُسجّل فرق الحساب في دفتر الخزينة فقط.' : 'Enter the verified balance from the bank statement or cash count. The difference is recorded in the treasury book.')
        : (isAr ? 'سجّل مبلغ التمويل المستلم بالفعل بموجب مرجع إيداع. يزيد رصيد الخزينة ورأس مال المالك.' : 'Record funding already received, with a deposit reference. It increases the treasury balance and owner capital.')}</p>
      <label className="grid gap-1 text-sm">{isAr ? 'حساب الخزينة' : 'Treasury account'}
        <select required value={accountId} onChange={event => setAccountId(event.target.value)} className="rounded-lg border bg-white p-2">
          <option value="">{isAr ? 'اختر حسابًا' : 'Select an account'}</option>
          {eligible.map(account => <option key={account.id} value={account.id}>{isAr ? account.nameAr : account.nameEn || account.nameAr}</option>)}
        </select>
      </label>
      <Input required type="number" min={action === 'align' ? '0' : '0.01'} step="0.01" value={amount} onChange={event => setAmount(event.target.value)}
        label={action === 'align' ? (isAr ? 'الرصيد المؤكد بالريال' : 'Verified balance (SAR)') : (isAr ? 'مبلغ التمويل بالريال' : 'Funding amount (SAR)')} />
      <Input required minLength={4} maxLength={200} value={reference} onChange={event => setReference(event.target.value)} label={isAr ? 'مرجع الإثبات' : 'Evidence reference'} />
      {error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{error}</p>}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button type="submit" loading={busy}>{isAr ? 'تسجيل' : 'Record'}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => setAction(null)}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
        {error && <Button type="button" variant="ghost" disabled={busy} onClick={() => setReload(value => value + 1)}>{isAr ? 'تحديث الأرصدة' : 'Refresh balances'}</Button>}
      </div>
    </form>}
  </Card>;
}
