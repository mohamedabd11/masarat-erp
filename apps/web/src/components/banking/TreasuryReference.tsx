import Link from 'next/link';
import type { TreasuryReference as Reference } from '@/lib/treasury-references';

export function TreasuryReference({ value, locale }: { value: Partial<Reference> & { reference?: string }; locale: string }) {
  const ar = locale === 'ar';
  const label: Record<string, [string, string]> = { supplier_payment: ['سند صرف / استرداد', 'Payment / recovery voucher'], payment: ['تحصيل / استرداد', 'Collection / refund'], receipt: ['سند قبض', 'Receipt'], cheque: ['شيك', 'Cheque'], salary_payment: ['صرف راتب', 'Salary payment'], journal: ['قيد محاسبي', 'Journal'], transfer: ['تحويل', 'Transfer'] };
  const number = value.documentNumber || (value.reference && !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(value.reference) ? value.reference : null);
  return <div className="space-y-1 text-xs text-content-secondary">
    <p>{value.isReversal && (ar ? 'عكس / استرداد · ' : 'Reversal / recovery · ')}{label[value.sourceKind || '']?.[ar ? 0 : 1] || (ar ? 'حركة خزينة' : 'Treasury movement')}</p>
    {number ? value.documentPath ? <Link href={`/${locale}${value.documentPath}`} className="font-semibold text-brand-700 underline"><bdi>{number}</bdi></Link> : <bdi>{number}</bdi>
      : <span>{ar ? 'مرجع المصدر غير مسجل أو غير متاح لهذا الحساب' : 'Source reference is unrecorded or unavailable to this account'}</span>}
    {value.party && <p className="break-words">{value.party}</p>}
    {value.journalPath && value.journalNumber && !(value.journalPath === value.documentPath && value.journalNumber === number) && <Link href={`/${locale}${value.journalPath}`} className="block text-brand-700 underline"><bdi>{value.journalNumber}</bdi></Link>}
  </div>;
}
