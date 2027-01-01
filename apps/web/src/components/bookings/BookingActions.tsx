'use client';

import { useEffect, useState } from 'react';
import { useLocale } from 'next-intl';
import Link from 'next/link';
import { useAuth } from '@masarat/firebase';
import { CreateInvoiceButton } from './CreateInvoiceButton';
import { ProcessPaymentModal } from './ProcessPaymentModal';
import { SupplierPaymentModal } from './SupplierPaymentModal';
import { Button } from '@/components/ui/Button';
import { Banknote } from 'lucide-react';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { SectionAccess } from '@/components/ui/SectionAccess';

interface BookingActionsProps {
  bookingId: string;
  agencyId: string;
  bookingStatus: string;
  existingInvoiceId?: string;
  grandTotalHalalas: number;
  paidHalalas: number;
  creditedHalalas?: number;
  onPaidChange?: (paidHalalas: number) => void;
  onInvoiceCreated?: (invoiceId: string, invoiceNumber: string) => void;
}

export function BookingActions({
  bookingId,
  agencyId,
  bookingStatus,
  existingInvoiceId,
  grandTotalHalalas,
  paidHalalas,
  creditedHalalas = 0,
  onPaidChange,
  onInvoiceCreated,
}: BookingActionsProps) {
  const locale = useLocale();
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const { canAccess, canWrite } = useSubscription();
  const canWriteInvoices = !!user && canWrite('invoices');
  const [invoiceId, setInvoiceId] = useState(existingInvoiceId);
  const [paid, setPaid] = useState(paidHalalas);
  const [showPayment, setShowPayment]           = useState(false);
  const [showSupplierPayment, setShowSupplierPayment] = useState(false);

  useEffect(() => setInvoiceId(existingInvoiceId), [existingInvoiceId]);
  useEffect(() => setPaid(paidHalalas), [paidHalalas]);

  const [recoveredBalance, setRecoveredBalance] = useState<{
    invoiceId: string; paid: number; due: number;
  } | null>(null);
  const useRecoveredDue = recoveredBalance?.invoiceId === invoiceId && recoveredBalance?.paid === paid;
  const remaining = useRecoveredDue ? recoveredBalance.due : Math.max(0, grandTotalHalalas - paid - creditedHalalas);
  const isFullyPaid = remaining <= 0;
  const isCancelled = bookingStatus === 'cancelled';

  function handleInvoiceCreated(newInvoiceId: string, invoiceNumber: string) {
    setInvoiceId(newInvoiceId);
    onInvoiceCreated?.(newInvoiceId, invoiceNumber);
  }

  return (
    <>
      {/* Invoice action */}
      <div className="pt-4 border-t border-surface-border space-y-3">
        {canWriteInvoices ? (
          <>
            {!isCancelled && (
              <CreateInvoiceButton
                bookingId={bookingId}
                agencyId={agencyId}
                bookingStatus={bookingStatus}
                existingInvoiceId={invoiceId}
                grandTotalHalalas={grandTotalHalalas}
                onSuccess={handleInvoiceCreated}
              />
            )}

            {/* Payment action — only when invoice exists and not fully paid */}
            {!isCancelled && invoiceId && !isFullyPaid && (
              <Button
                fullWidth
                size="sm"
                onClick={() => setShowPayment(true)}
              >
                {isAr ? 'تسجيل دفعة' : 'Record Payment'}
              </Button>
            )}

            {!isCancelled && invoiceId && (
              <Link href={`/${locale}/invoices/${encodeURIComponent(invoiceId)}`}
                className="block rounded-lg border border-slate-200 p-2 text-center text-sm text-brand-700 hover:underline">
                {isAr ? 'الإشعار الدائن والاسترداد من الفاتورة' : 'Credit note and refund on the invoice'}
              </Link>
            )}

            {/* Payment voucher - general */}
            {!isCancelled && canAccess('supplier_payments') && (
              <Button
                fullWidth
                size="sm"
                variant="ghost"
                onClick={() => setShowSupplierPayment(true)}
                className="text-slate-600 hover:bg-slate-50 border border-slate-200"
              >
                <Banknote size={13} />
                {isAr ? 'تسجيل سند صرف' : 'Record Payment Voucher'}
              </Button>
            )}
          </>
        ) : (
          <p className="text-xs text-slate-400">{isAr ? 'للعرض فقط' : 'Read-only'}</p>
        )}

        {/* Quick link to invoice page when exists */}
        {invoiceId && canAccess('invoices') && (
          <Link
            href={`/${locale}/invoices/${invoiceId}`}
            className="block text-center text-xs text-brand-600 hover:underline"
          >
            {isAr ? 'عرض الفاتورة كاملة' : 'View Full Invoice'} →
          </Link>
        )}
      </div>

      {showPayment && invoiceId && !isFullyPaid && !isCancelled && (
        <ProcessPaymentModal
          bookingId={bookingId}
          invoiceId={invoiceId}
          agencyId={agencyId}
          remainingDueHalalas={remaining}
          onClose={() => setShowPayment(false)}
          onSuccess={(newRemaining, current) => {
            // A prior credit reduces what can be collected, not the cash paid.
            const newPaid = current?.paidHalalas ?? (paid + remaining - newRemaining);
            setRecoveredBalance(current || useRecoveredDue ? { invoiceId, paid: newPaid, due: newRemaining } : null);
            setPaid(newPaid);
            onPaidChange?.(newPaid);
            // لا نُغلق النافذة هنا — المستخدم يحتاج يرى زر "طباعة سند القبض" أولاً
          }}
        />
      )}

      {showSupplierPayment && (
        <SectionAccess feature="supplier_payments" fallback={null}>
        <SupplierPaymentModal
          bookingId={bookingId}
          agencyId={agencyId}
          onClose={() => setShowSupplierPayment(false)}
        />
        </SectionAccess>
      )}
    </>
  );
}
