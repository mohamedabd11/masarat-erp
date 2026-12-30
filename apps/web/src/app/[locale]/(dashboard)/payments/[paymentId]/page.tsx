'use client';

export const dynamic = 'force-dynamic';

import { useDocumentPrint } from '@/hooks/useDocumentPrint';
import { apiFetch as printFetch } from '@/lib/api-client';
import { useState, useEffect } from 'react';
import { useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';
import { PrintableReceiptVoucher } from '@/components/payments/PrintableReceiptVoucher';
import type { ReceiptVoucherData } from '@/components/payments/PrintableReceiptVoucher';
import { Printer, ArrowRight, ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { useSearchParams } from 'next/navigation';

export default function ReceiptVoucherPage({
  params,
}: {
  params: { locale: string; paymentId: string };
}) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const documentPrint = useDocumentPrint(['payments'], locale, params.paymentId);
  const [printSnapshot, setPrintSnapshot] = useState('');
  const [data, setData] = useState<ReceiptVoucherData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const { canAccess } = useSubscription();
  const searchParams = useSearchParams();
  const requested = searchParams.get('from');
  const backSection = requested === 'receipt-vouchers' && canAccess('payments') ? 'receipt-vouchers' : requested === 'bookings' && canAccess('bookings') ? 'bookings' : canAccess('payments') ? 'payments' : 'dashboard';

  const BackIcon = isAr ? ArrowRight : ArrowLeft;

  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    async function load() {
      try {
        const { apiFetch } = await import('@/lib/api-client');

        // ── 1. Load payment ───────────────────────────────────────────────
        const payResult = await apiFetch<{ payment: Record<string, unknown> }>(`/api/payments/${params.paymentId}`);
        const pay = payResult.payment;

        // ── 2. Load invoice (for invoiceNumber + customer) ────────────────
        let invoiceNumber = (pay['invoiceId'] as string | undefined) ?? '';
        let bookingNumber: string | undefined;
        let customerNameAr = '';
        let customerNameEn = '';
        let customerPhone = '';

        if (pay['invoiceId']) {
          try {
            const invResult = await apiFetch<{ invoice: Record<string, unknown> }>(`/api/invoices/${pay['invoiceId'] as string}`);
            const inv = invResult.invoice;
            invoiceNumber = (inv['invoiceNumber'] as string | undefined) ?? (pay['invoiceId'] as string);
            const buyer = inv['buyer'] as Record<string, unknown> | undefined;
            const buyerName = buyer?.['name'] as Record<string, unknown> | undefined;
            customerNameAr = (inv['buyerNameAr'] as string | undefined) ?? (buyerName?.['ar'] as string | undefined) ?? (inv['customerName'] as string | undefined) ?? '';
            customerNameEn = (inv['buyerNameEn'] as string | undefined) ?? (buyerName?.['en'] as string | undefined) ?? '';
            customerPhone  = (inv['buyerPhone'] as string | undefined) ?? (buyer?.['phone'] as string | undefined) ?? (inv['customerPhone'] as string | undefined) ?? '';
          } catch { /* invoice may not exist */ }
        }

        // ── 3. Load booking (for bookingNumber) ───────────────────────────
        if (pay['bookingId']) {
          try {
            const bkResult = await apiFetch<{ booking: Record<string, unknown> }>(`/api/bookings/${pay['bookingId'] as string}`);
            const bk = bkResult.booking;
            bookingNumber = bk['bookingNumber'] as string | undefined;
            if (!customerNameAr) {
              const bkCustomer = bk['customerName'] as Record<string, unknown> | string | undefined;
              customerNameAr = typeof bkCustomer === 'string' ? bkCustomer : ((bkCustomer?.['ar'] as string | undefined) ?? (bk['customerNameAr'] as string | undefined) ?? '');
              customerNameEn = typeof bkCustomer === 'object' && bkCustomer ? ((bkCustomer['en'] as string | undefined) ?? '') : (bk['customerNameEn'] as string | undefined) ?? '';
            }
            if (!customerPhone) customerPhone = (bk['customerPhone'] as string | undefined) ?? '';
          } catch { /* booking may not exist */ }
        }

        // Fallback for standalone receipts not tied to an invoice
        if (!customerNameAr) customerNameAr = (pay['customerNameAr'] as string | undefined) ?? (pay['customerName'] as string | undefined) ?? '';
        if (!customerNameEn) customerNameEn = (pay['customerNameEn'] as string | undefined) ?? '';
        if (!customerPhone)  customerPhone  = (pay['customerPhone']  as string | undefined) ?? '';

        // ── 4. Load agency (for seller info) ──────────────────────────────
        const settingsResult = await apiFetch<{ agency: Record<string, unknown> }>('/api/settings?view=document');
        const ag = settingsResult.agency;

        if (cancelled) return;

        // ── 5. Use the posted voucher number ─────────────────────────
        const voucherNumber = (pay['voucherNumber'] as string | undefined) ?? (pay['receiptNumber'] as string | undefined) ?? '—';

        const payCreatedAt = pay['createdAt'] as string | undefined;
        const receipt: ReceiptVoucherData = {
          voucherNumber,
          isRefund: pay['isRefund'] === 'true' || Number(pay['amountHalalas']) < 0,
          reversed: pay['reversed'] === true,
          paymentId: params.paymentId,
          issuedDate: payCreatedAt ? new Date(payCreatedAt) : new Date(),
          amountHalalas: (pay['amountHalalas'] as number | undefined) ?? 0,
          paymentMethod: (pay['method'] as string | undefined) ?? (pay['paymentMethod'] as string | undefined) ?? 'cash',
          reference: (pay['reference'] as string | undefined) || undefined,
          notes: (pay['notes'] as string | undefined) || (pay['description'] as string | undefined) || undefined,
          invoiceNumber,
          bookingNumber,
          customer: {
            nameAr: customerNameAr,
            nameEn: customerNameEn,
            phone: customerPhone || undefined,
          },
          agency: {
            nameAr: (ag['nameAr'] as string | undefined) ?? '',
            nameEn: (ag['nameEn'] as string | undefined) ?? '',
            logoUrl: (ag['logoUrl'] as string | undefined) || undefined,
            isVatRegistered: (ag['isVatRegistered'] as boolean | undefined) === true,
            phone: (ag['contactPhone'] as string | undefined) || (ag['phone'] as string | undefined) || undefined,
            vatNumber: (ag['vatNumber'] as string | undefined) || undefined,
            crNumber: (ag['crNumber'] as string | undefined) || undefined,
            address: {
              city: (ag['city'] as string | undefined) ?? '',
            },
          },
        };

        setPrintSnapshot(JSON.stringify(pay));
        setData(receipt);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'حدث خطأ');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [params.paymentId, isAr, user]);

  function printVoucher() {
    if (!data) return;
    void documentPrint.print(async signal => {
      const fresh = await printFetch<{ payment: { id: string; amountHalalas: number; voucherNumber?: string } }>(`/api/payments/${params.paymentId}`, { signal, cache: 'no-store' });
      if (fresh.payment.id !== params.paymentId || JSON.stringify(fresh.payment) !== printSnapshot) throw Error('Voucher changed; reload');
      const element = document.getElementById('receipt-voucher'); if (!element) throw Error('Voucher unavailable');
      return { element, options: { title: isAr ? (data.isRefund ? 'سند استرداد' : 'سند قبض') : (data.isRefund ? 'Refund Voucher' : 'Receipt Voucher'), agencyName: isAr ? data.agency.nameAr : data.agency.nameEn || data.agency.nameAr, subtitle: `${data.voucherNumber} · SAR` } };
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
        <Link href={`/${locale}/${backSection}`}>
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
      {/* Print toolbar — hidden when printing */}
      <div className="print:hidden flex items-center justify-center gap-3 mb-6">
        <Button
          onClick={printVoucher} disabled={documentPrint.busy}
          className="gap-2"
        >
          <Printer size={16} />
          {isAr ? 'طباعة السند' : 'Print Voucher'}
        </Button>
        <Link href={`/${locale}/${backSection}`}>
          <Button variant="outline" size="sm">
            <BackIcon size={14} />
            {isAr ? 'العودة' : 'Back'}
          </Button>
        </Link>
      </div>

      {/* Receipt */}
      <PrintableReceiptVoucher data={data} />

      {/* Print styles */}
      <style>{`
        @media print {
          body { background: white !important; }
          #receipt-voucher { box-shadow: none !important; }
          .print\\:hidden { display: none !important; }
        }
      `}</style>
    </div>
  );
}
