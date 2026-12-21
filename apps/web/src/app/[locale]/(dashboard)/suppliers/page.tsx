import { SuppliersClient } from '@/components/suppliers/SuppliersClient';

export default function SuppliersPage({ params, searchParams }: { params: { locale: string }; searchParams: { record?: string } }) {
  return <SuppliersClient key={searchParams.record ?? 'all'} locale={params.locale} recordId={searchParams.record} />;
}
