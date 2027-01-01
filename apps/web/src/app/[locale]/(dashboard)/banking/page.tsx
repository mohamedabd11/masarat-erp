export const dynamic = 'force-dynamic';
import { BankingClient } from '@/components/banking/BankingClient';
import { UpgradeGate } from '@/components/ui/UpgradeGate';
export default function BankingPage({ params }: { params: { locale: string } }) { return <UpgradeGate feature="banking"><BankingClient locale={params.locale} /></UpgradeGate>; }
