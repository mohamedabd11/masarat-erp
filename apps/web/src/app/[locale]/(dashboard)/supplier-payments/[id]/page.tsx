'use client';

export const dynamic = 'force-dynamic';

import { useDocumentPrint } from '@/hooks/useDocumentPrint';
import { apiFetch as printFetch } from '@/lib/api-client';
import { useState, useEffect } from 'react';
import { useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';
import { PrintablePaymentVoucher } from '@/components/payments/PrintablePaymentVoucher';
import type { PaymentVoucherData } from '@/components/payments/PrintablePaymentVoucher';
import { Printer, ArrowRight, ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { formatCurrency } from '@/lib/utils';
import { apiFetch } from '@/lib/api-client';
import { Input } from '@/components/ui/Input';

interface VoucherJournal {
  entryNumber: string;
  lines: { id: string; accountCode: string; accountNameAr: string | null; accountNameEn: string | null;
    debitHalalas: number; creditHalalas: number }[];
}

export default function SupplierPaymentVoucherPage({
  params,
}: {
  params: { locale: string; id: string };
}) {
  const locale = useLocale();
  const isAr   = locale === 'ar';
  const { user } = useAuth();
  const documentPrint = useDocumentPrint(['supplier_payments'], locale, params.id);
  const [printSnapshot, setPrintSnapshot] = useState('');
  const [data, setData]       = useState<PaymentVoucherData | null>(null);
  const [journal, setJournal] = useState<VoucherJournal | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');
  const [correction, setCorrection] = useState<{ entryNumber: string; date: string } | null>(null);
  const [eligible, setEligible] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [correctionError, setCorrectionError] = useState('');

  const BackIcon = isAr ? ArrowRight : ArrowLeft;

  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    async function load() {
      try {
        // ── 1. Load supplier payment record ────────────────────────────────
        const result = await apiFetch<{
          payment: Record<string, unknown>; journal: VoucherJournal | null;
          correction: typeof correction; eligibleForCorrection: boolean; originalPayment: PaymentVoucherData['originalPayment'];
        }>(`/api/supplier-payments/${params.id}`);
        const rec = result.payment;

        // ── 2. Load agency info ────────────────────────────────────────────
        const settingsData = await apiFetch<{ agency: Record<string, unknown> }>('/api/settings?view=document');
        const ag = settingsData.agency;

        if (cancelled) return;

        // ── 3. Build voucher number ────────────────────────────────────────
        const voucherNumber = (rec['voucherNumber'] as string | undefined)
          ?? '—';

        const createdAtVal = rec['createdAt'] as string | undefined;
        const voucher: PaymentVoucherData = {
          voucherNumber,
          isRefund: rec['isRefund'] === 'true' || !!rec['originalPaymentId'],
          originalPayment: result.originalPayment,
          status: String(rec['status'] ?? ''),
          recordId:        params.id,
          issuedDate:      rec['date'] ? new Date(String(rec['date']) + 'T12:00:00Z') : createdAtVal ? new Date(createdAtVal) : new Date(),
          amountHalalas:   (rec['amountHalalas'] as number | undefined) ?? 0,
          paymentMethod:   (rec['method'] as string | undefined) ?? (rec['paymentMethod'] as string | undefined) ?? 'cash',
          reference:       (rec['reference'] as string | undefined) || undefined,
          notes:           (rec['notes'] as string | undefined)     || undefined,
          bookingNumber:   (rec['bookingNumber'] as string | undefined) ?? undefined,
          payeeName:       (rec['payeeName'] as string | undefined) ?? (rec['supplierName'] as string | undefined) ?? '',
          expenseCategory: (rec['expenseCategory'] as string | undefined) ?? undefined,
          agency: {
            nameAr:    (ag['nameAr'] as string | undefined)       ?? '',
            nameEn:    (ag['nameEn'] as string | undefined)       ?? '',
            logoUrl:   (ag['logoUrl'] as string | undefined)      || undefined,
            phone:     (ag['contactPhone'] as string | undefined) || undefined,
            vatNumber: (ag['vatNumber'] as string | undefined)    || undefined,
            crNumber:  (ag['crNumber'] as string | undefined)     || undefined,
            address:   {
              city: (ag['city'] as string | undefined) ?? '',
            },
          },
        };

        setPrintSnapshot(JSON.stringify([result.payment, result.originalPayment]));
        setData(voucher);
        setJournal(result.journal);
        setCorrection(result.correction);
        setEligible(result.eligibleForCorrection);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'حدث خطأ');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [params.id, isAr, user]);

  async function saveCorrection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    setBusy(true);
    setCorrectionError('');
    try {
      const result = await apiFetch<{ entryNumber: string; date: string }>(`/api/supplier-payments/${params.id}/reclassify-expense`, {
        method: 'POST', body: JSON.stringify({ reason }),
      });
      setCorrection(result);
      setCorrecting(false);
    } catch (err) {
      setCorrectionError(err instanceof Error ? err.message : (isAr ? 'تعذّر تصحيح السند' : 'Unable to correct the voucher'));
    } finally { setBusy(false); }
  }

  function printVoucher() {
    if (!data) return;
    void documentPrint.print(async signal => {
      const fresh = await printFetch<{ payment: { id: string; amountHalalas: number }; originalPayment: PaymentVoucherData['originalPayment'] }>(`/api/supplier-payments/${params.id}`, { signal, cache: 'no-store' });
      if (fresh.payment.id !== params.id || JSON.stringify([fresh.payment, fresh.originalPayment]) !== printSnapshot) throw Error('Voucher changed; reload');
      const element = document.getElementById('payment-voucher'); if (!element) throw Error('Voucher unavailable');
      return { element, options: { title: isAr ? (data.isRefund ? 'سند استرداد مبلغ مصروف' : 'سند صرف') : (data.isRefund ? 'Payment Refund Voucher' : 'Payment Voucher'), agencyName: isAr ? data.agency.nameAr : data.agency.nameEn || data.agency.nameAr, subtitle: `${data.voucherNumber} · SAR` } };
    });
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center flex-col gap-4">
        <p className="text-slate-500">{error || (isAr ? 'السند غير موجود' : 'Voucher not found')}</p>
        <Link href={`/${locale}/supplier-payments`}>
          <Button variant="outline" size="sm">
            <BackIcon size={14} />
            {isAr ? 'العودة' : 'Back'}
          </Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 py-6">
      {documentPrint.error && <p role="alert" className="print:hidden text-center text-red-700">{documentPrint.error}</p>}
      {/* Print toolbar */}
      <div className="print:hidden flex items-center justify-center gap-3 mb-6">
        <Button onClick={printVoucher} disabled={documentPrint.busy} className="gap-2">
          <Printer size={16} />
          {isAr ? (data.isRefund ? 'طباعة سند الاسترداد' : 'طباعة سند الصرف') : (data.isRefund ? 'Print Payment Refund' : 'Print Payment Voucher')}
        </Button>
        <Link href={`/${locale}/supplier-payments`}>
          <Button variant="outline" size="sm">
            <BackIcon size={14} />
            {isAr ? 'العودة' : 'Back'}
          </Button>
        </Link>
      </div>

      <PrintablePaymentVoucher data={data} />
      {correction ? <p role="status" className="mx-auto mt-4 max-w-3xl rounded-xl bg-emerald-50 p-4 text-sm text-emerald-800">
        {isAr ? 'تم تصنيف المصروف بقيد التصحيح ' : 'Expense reclassified by journal entry '}<bdi>{correction.entryNumber}</bdi>
      </p> : eligible && ['owner', 'admin', 'manager', 'accountant'].includes(user?.claims.role ?? '') && (
        <div className="mx-auto mt-4 max-w-3xl rounded-xl border bg-white p-4 print:hidden">
          {!correcting ? <Button variant="outline" onClick={() => setCorrecting(true)}>
            {isAr ? 'تصحيح التصنيف إلى مصروف تشغيلي' : 'Reclassify as operating expense'}
          </Button> : <form onSubmit={saveCorrection} className="space-y-3">
            <p className="text-sm">{isAr ? 'يرحّل قيدًا من المصروفات التشغيلية إلى ذمم الموردين لتصحيح هذا السند.' : 'Posts a correction debiting operating expenses and crediting supplier payables.'}</p>
            <Input label={isAr ? 'سبب التصحيح ومرجع الإثبات' : 'Reason and evidence reference'} name="reason" required minLength={5} maxLength={500} />
            {correctionError && <p role="alert" className="text-sm text-red-700">{correctionError}</p>}
            <div className="flex gap-2">
              <Button type="submit" loading={busy}>{isAr ? 'ترحيل التصحيح' : 'Post correction'}</Button>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setCorrecting(false)}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
            </div>
          </form>}
        </div>
      )}
      {journal && (
        <section className="mx-auto mt-4 max-w-3xl space-y-2 rounded-xl bg-white p-4 print:hidden">
          <h2 className="font-semibold text-slate-900">
            {isAr ? 'قيد السند' : 'Voucher journal entry'} <bdi>{journal.entryNumber}</bdi>
          </h2>
          <ul className="divide-y divide-slate-100 text-sm">
            {journal.lines.map(line => (
              <li key={line.id} className="flex flex-wrap justify-between gap-x-4 py-2">
                <span><bdi>{line.accountCode}</bdi> {isAr ? line.accountNameAr : line.accountNameEn}</span>
                <span>{line.debitHalalas > 0 ? (isAr ? 'مدين' : 'Debit') : (isAr ? 'دائن' : 'Credit')}{' '}
                  {formatCurrency(line.debitHalalas || line.creditHalalas, isAr ? 'ar-SA' : 'en-SA')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <style>{`
        @media print {
          body { background: white !important; }
          #payment-voucher { box-shadow: none !important; }
          .print\\:hidden { display: none !important; }
        }
      `}</style>
    </div>
  );
}
