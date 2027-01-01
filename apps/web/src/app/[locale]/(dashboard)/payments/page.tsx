export const dynamic = 'force-dynamic';
import { PaymentsClient } from '@/components/payments/PaymentsClient';
import { SectionAccess } from '@/components/ui/SectionAccess';

export default function PaymentsPage({ params }: { params: { locale: string } }) {
  return <SectionAccess feature="payments"><PaymentsClient locale={params.locale} /></SectionAccess>;
}
