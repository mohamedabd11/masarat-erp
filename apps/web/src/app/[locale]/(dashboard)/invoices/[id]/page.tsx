export const dynamic = 'force-dynamic';

import { SectionAccess } from '@/components/ui/SectionAccess';
import { InvoiceDetailClient } from '@/components/invoices/InvoiceDetailClient';

export default function InvoiceDetailPage({
  params,
}: {
  params: { locale: string; id: string };
}) {
  return (
    <SectionAccess feature="invoices">
      <InvoiceDetailClient locale={params.locale} invoiceId={params.id} />
    </SectionAccess>
  );
}
