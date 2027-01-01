export const dynamic = 'force-dynamic';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { InvoicesClient } from '@/components/invoices/InvoicesClient';

export default function InvoicesPage({ params }: { params: { locale: string } }) {
  return (
    <SectionAccess feature="invoices">
      <div className="space-y-6">
        <InvoicesClient locale={params.locale} />
      </div>
    </SectionAccess>
  );
}
