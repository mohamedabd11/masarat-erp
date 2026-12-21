import { EmployeesClient } from '@/components/employees/EmployeesClient';
import { UpgradeGate } from '@/components/ui/UpgradeGate';

export default function EmployeesPage({ params, searchParams }: { params: { locale: string }; searchParams: { record?: string } }) {
  return (
    <UpgradeGate feature="employees">
      <EmployeesClient key={searchParams.record ?? 'all'} locale={params.locale} recordId={searchParams.record} />
    </UpgradeGate>
  );
}
