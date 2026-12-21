import { SectionAccess } from '@/components/ui/SectionAccess';
export const dynamic = 'force-dynamic';
import { CustomersClient } from '@/components/customers/CustomersClient';

export default function CustomersPage({ params }: { params: { locale: string } }) {
  return <SectionAccess feature="customers"><CustomersClient locale={params.locale} /></SectionAccess>;
}
