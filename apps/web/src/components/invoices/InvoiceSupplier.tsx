'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { apiFetch } from '@/lib/api-client';
import { formatCurrency } from '@/lib/utils';

interface Supplier {
  id: string;
  nameAr: string;
  nameEn: string | null;
}
interface Attribution {
  linked: Supplier[];
  candidate: (Supplier & { amount: number }) | null;
}

export function InvoiceSupplier({ invoiceId, locale }: { invoiceId: string; locale: string }) {
  const { isLoading, canAccess } = useSubscription();
  const allowed = !isLoading && canAccess('invoices') && canAccess('accounting');
  const isAr = locale === 'ar';
  const [attribution, setAttribution] = useState<Attribution | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const url = `/api/invoices/${invoiceId}/supplier`;

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    apiFetch<{ supplier: Attribution | null }>(url, { signal: controller.signal })
      .then(({ supplier }) => { if (!controller.signal.aborted) setAttribution(supplier); })
      .catch(() => { if (!controller.signal.aborted) setError(isAr ? 'تعذر تحميل إسناد المورد.' : 'Could not load supplier attribution.'); });
    return () => controller.abort();
  }, [allowed, url, isAr]);

  if (!allowed || (!attribution && !error)) return null;
  const name = (supplier: Supplier) => isAr ? supplier.nameAr : supplier.nameEn || supplier.nameAr;
  const candidate = attribution?.candidate;

  async function assignSupplier() {
    if (!candidate || busy) return;
    setError('');
    setBusy(true);
    try {
      const { supplier } = await apiFetch<{ supplier: Attribution }>(url, {
        method: 'POST',
        body: JSON.stringify({ supplierId: candidate.id, expectedAmount: candidate.amount }),
      });
      setAttribution(supplier);
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر إسناد المورد.' : 'Could not assign the supplier.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-surface-border bg-white p-4 space-y-2">
      <h2 className="text-sm font-semibold">{isAr ? 'مورد الفاتورة' : 'Invoice supplier'}</h2>
      {attribution?.linked.map(supplier => canAccess('suppliers') ? (
        <Link key={supplier.id} href={`/${locale}/suppliers/${supplier.id}`} className="block text-sm text-brand-700">
          {name(supplier)}
        </Link>
      ) : <p key={supplier.id} className="text-sm">{name(supplier)}</p>)}
      {candidate && (
        <>
          <p className="text-sm">{name(candidate)} · {formatCurrency(candidate.amount, isAr ? 'ar-SA' : 'en-SA')}</p>
          <p className="text-xs text-slate-600">{isAr
            ? 'الاسم مأخوذ من بنود الحجز. يؤكد الإسناد ظهور الرصيد في كشف المورد من القيد الأصلي.'
            : 'The name comes from the booking lines. Assigning it adds the existing payable to the supplier statement.'}</p>
          <Button size="sm" variant="outline" onClick={() => void assignSupplier()} disabled={busy}>
            {isAr ? 'تأكيد إسناد الرصيد للمورد' : 'Confirm supplier assignment'}
          </Button>
        </>
      )}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </section>
  );
}
