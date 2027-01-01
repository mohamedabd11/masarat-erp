'use client';

import { useSubscription } from '@/providers/SubscriptionProvider';
import { useLocale } from 'next-intl';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { UserPlus } from 'lucide-react';

export function NewCustomerButton({ label }: { label: string }) {
  const { canWrite } = useSubscription();
  const locale = useLocale();
  if (!canWrite('customers')) return null;
  return (
    <Link href={`/${locale}/customers/new`}>
      <Button>
        <UserPlus size={16} />
        {label}
      </Button>
    </Link>
  );
}
