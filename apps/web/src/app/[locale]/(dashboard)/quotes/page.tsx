export const dynamic = 'force-dynamic';
import { QuotesClient } from '@/components/quotes/QuotesClient';

export default function QuotesPage({ params }: { params: { locale: string } }) { return <QuotesClient locale={params.locale} />; }
