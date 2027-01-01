'use client';

import { useDocumentPrint } from '@/hooks/useDocumentPrint';
import { makePrintTable } from '@/lib/print-table';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '@/lib/api-client';
import { useAuth } from '@masarat/firebase';
import { formatCurrency } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';

interface Statement {
  supplier: { nameAr: string; nameEn: string | null; balanceHalalas: number };
  documentedHalalas: number;
  differenceHalalas: number;
  rows: { id: string; number: string | null; type: string; date: string; debitHalalas: number; creditHalalas: number }[];
}

export default function SupplierStatement({ params }: { params: { locale: string; id: string } }) {
  return <SectionAccess feature="accounting"><StatementContent params={params} /></SectionAccess>;
}

function StatementContent({ params }: { params: { locale: string; id: string } }) {
  const isAr = params.locale === 'ar';
  const { user } = useAuth();
  const documentPrint = useDocumentPrint(['accounting', 'suppliers'], params.locale, params.id);
  const [result, setResult] = useState<Statement | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [visible, setVisible] = useState(50);
  const money = (value: number) => formatCurrency(value, isAr ? 'ar-SA' : 'en-SA');

  useEffect(() => {
    if (!user) return;
    const abort = new AbortController();
    setFailed(false);
    setResult(null);
    apiFetch<Statement>(`/api/suppliers/${encodeURIComponent(params.id)}/statement`, { signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setResult(data); })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [params.id, user, reload]);

  function printStatement() { void documentPrint.print(async signal => {
    const [document, { agency }] = await Promise.all([apiFetch<Statement>(`/api/suppliers/${encodeURIComponent(params.id)}/statement`, { signal, cache: 'no-store' }), apiFetch<{ agency: { nameAr: string; nameEn?: string } }>('/api/settings?view=document', { signal, cache: 'no-store' })]);
    return { element: makePrintTable({ fields: [[isAr ? 'المورد' : 'Supplier', isAr ? document.supplier.nameAr : document.supplier.nameEn || document.supplier.nameAr]],
      columns: isAr ? ['التاريخ','المستند','النوع','مدين','دائن'] : ['Date','Document','Type','Debit','Credit'],
      rows: document.rows.map(row => [row.date, row.number || '—', row.type, money(row.debitHalalas), money(row.creditHalalas)]),
      totals: [[isAr ? 'رصيد المورد' : 'Supplier balance', money(document.supplier.balanceHalalas)], [isAr ? 'الرصيد الموثق' : 'Documented balance', money(document.documentedHalalas)], [isAr ? 'الفرق' : 'Difference', money(document.differenceHalalas)]],
    }), options: { title: isAr ? 'كشف حساب المورد' : 'Supplier statement', agencyName: isAr ? agency.nameAr : agency.nameEn || agency.nameAr, subtitle: 'SAR' } };
  }); }
  return <div className="space-y-5">
    <Link href={`/${params.locale}/suppliers`} className="text-sm font-semibold text-brand-700 print:hidden">{isAr ? 'الموردون' : 'Suppliers'}</Link>
    {documentPrint.error && <p role="alert" className="text-red-700">{documentPrint.error}</p>}
    <Button className="print:hidden" onClick={printStatement} disabled={!result || failed || documentPrint.busy}>{isAr ? 'طباعة الكشف' : 'Print statement'}</Button>
    <h1 className="text-xl font-bold">{isAr ? 'كشف حساب المورد' : 'Supplier statement'}</h1>
    {failed ? <div role="alert" className="space-y-3 text-red-700">
      <p>{isAr ? 'تعذّر تحميل كشف الحساب' : 'Unable to load the statement'}</p>
      <Button variant="outline" onClick={() => setReload(value => value + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
    </div> : !result ? <div className="py-16 text-center"><Spinner /></div> : <>
      <p className="font-semibold">{isAr ? result.supplier.nameAr : result.supplier.nameEn || result.supplier.nameAr}</p>
      <dl className="grid max-w-md grid-cols-2 gap-2 rounded-xl border bg-white p-4 text-sm">
        <dt>{isAr ? 'رصيد حساب المورد' : 'Supplier account balance'}</dt><dd>{money(result.supplier.balanceHalalas)}</dd>
        <dt>{isAr ? 'صافي الحركات الموثّقة' : 'Net documented activity'}</dt><dd>{money(result.documentedHalalas)}</dd>
        {result.differenceHalalas !== 0 && <>
          <dt className="text-amber-800">{isAr ? 'فرق غير مطابق للحركات' : 'Unreconciled difference'}</dt><dd className="text-amber-800">{money(result.differenceHalalas)}</dd>
        </>}
      </dl>
      {!result.rows.length ? <p>{isAr ? 'لا توجد حركات مرحّلة لهذا المورد' : 'No posted activity for this supplier'}</p> : <div className="overflow-x-auto rounded-xl border bg-white">
        <table className="w-full text-start text-sm">
          <thead className="bg-slate-50"><tr>
            {[isAr ? 'التاريخ' : 'Date', isAr ? 'المستند' : 'Document', isAr ? 'مدين' : 'Debit', isAr ? 'دائن' : 'Credit'].map(label => <th key={label} className="p-3 text-start">{label}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">{result.rows.slice(0, visible).map(row => (
            <tr key={row.id}>
              <td className="p-3"><bdi>{row.date}</bdi></td>
              <td className="p-3"><bdi>{row.number || '—'}</bdi></td>
              <td className="whitespace-nowrap p-3">{money(row.debitHalalas)}</td>
              <td className="whitespace-nowrap p-3">{money(row.creditHalalas)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>}
      {visible < result.rows.length && <Button variant="outline" onClick={() => setVisible(count => count + 50)}>{isAr ? 'عرض المزيد' : 'Show more'}</Button>}
    </>}
  </div>;
}
