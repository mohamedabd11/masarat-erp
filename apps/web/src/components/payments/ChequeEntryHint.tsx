 'use client';
import Link from 'next/link';
import { useSubscription } from '@/providers/SubscriptionProvider';
export function ChequeEntryHint({ locale, outgoing = false }: { locale: string; outgoing?: boolean }) {
  const { canAccess } = useSubscription();
  const isAr = locale === 'ar';
  return <p className="text-xs leading-relaxed text-slate-600">{outgoing
    ? (isAr ? 'لسداد مورد بشيك، سجّل الشيك الصادر من سجل الشيكات؛ لا تنشئ سند صرف ثانيًا لنفس الدفع.' : 'For supplier settlement by cheque, record an issued cheque in the cheque register; do not create another voucher for the same payment.')
    : (isAr ? 'للقبض بشيك، سجّل الشيك الوارد من سجل الشيكات وتابع تحصيله هناك؛ خيارات هذا السند تخص القبض المباشر.' : 'For a cheque receipt, record a received cheque and track its collection in the cheque register; this voucher records direct receipts.')}
    {canAccess('cheques') && <Link href={`/${locale}/cheques`} className="ms-2 font-semibold text-brand-700 underline">{isAr ? 'فتح سجل الشيكات' : 'Open cheque register'}</Link>}
  </p>;
}
