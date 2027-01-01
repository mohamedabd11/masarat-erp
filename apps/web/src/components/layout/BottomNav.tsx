'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useSubscription } from '@/providers/SubscriptionProvider';
import type { FeatureKey } from '@/lib/plan-features';
import { cn } from '@/lib/utils';
import { LayoutDashboard, ClipboardList, FileText, Menu, Plus } from 'lucide-react';

interface BottomNavProps {
  /** Opens the full navigation drawer (the "More" slot). */
  onMore: () => void;
}

interface Tab {
  key: FeatureKey;
  href: string;
  icon: typeof LayoutDashboard;
  labelAr: string;
  labelEn: string;
}

// The four day-to-day destinations either side of the central action button.
const LEFT_TABS: Tab[] = [
  { key: 'dashboard', href: '/dashboard', icon: LayoutDashboard, labelAr: 'الرئيسية', labelEn: 'Home' },
  { key: 'bookings',  href: '/bookings',  icon: ClipboardList,   labelAr: 'الحجوزات', labelEn: 'Bookings' },
];
const RIGHT_TABS: Tab[] = [
  { key: 'invoices',  href: '/invoices',  icon: FileText,        labelAr: 'الفواتير', labelEn: 'Invoices' },
];

/**
 * Mobile-only bottom tab bar. Hidden on lg+ (the sidebar takes over) and when
 * printing. The central elevated "+" launches a new service — the system's
 * primary action — and the "More" slot opens the full navigation drawer.
 */
export function BottomNav({ onMore }: BottomNavProps) {
  const locale = useLocale();
  const pathname = usePathname();
  const isAr = locale === 'ar';
  const { canAccess, isLoading } = useSubscription();
  if (isLoading) return null;

  function isActive(href: string): boolean {
    const full = `/${locale}${href}`;
    if (href === '/dashboard' || href === '/bookings') {
      return pathname === full || (href !== '/bookings' && pathname.startsWith(full + '/'));
    }
    return pathname === full || pathname.startsWith(full + '/');
  }

  function TabLink({ tab }: { tab: Tab }) {
    const active = isActive(tab.href);
    const Icon = tab.icon;
    return (
      <Link
        href={`/${locale}${tab.href}`}
        className={cn(
          'flex flex-col items-center justify-center gap-0.5 min-h-[3.25rem] flex-1',
          'transition-colors',
          active ? 'text-brand-600' : 'text-slate-400 hover:text-slate-600',
        )}
      >
        <Icon size={22} strokeWidth={active ? 2.4 : 2} />
        <span className="text-[11px] font-semibold leading-none">{isAr ? tab.labelAr : tab.labelEn}</span>
      </Link>
    );
  }

  return (
    <nav
      aria-label={isAr ? 'التنقل الرئيسي' : 'Main navigation'}
      className={cn(
        'lg:hidden print:hidden',
        'fixed bottom-0 inset-x-0 z-30',
        'glass-surface backdrop-blur-md border-t border-surface-border',
        'pb-safe-bottom',
      )}
    >
      <div className="grid grid-flow-col auto-cols-fr items-stretch min-h-16 px-1">
        {LEFT_TABS.filter(tab => canAccess(tab.key)).map(tab => <TabLink key={tab.key} tab={tab} />)}

        {/* Central elevated primary action — New Service */}
        {canAccess('bookings') && <div className="min-w-0 flex flex-col items-center justify-center gap-0.5 py-1">
          <Link
            href={`/${locale}/bookings/new`}
            aria-label={isAr ? 'خدمة جديدة' : 'New service'}
            className={cn(
              'flex items-center justify-center',
              'w-11 h-11 rounded-xl bg-brand-600 text-white',
              'shadow-card-hover',
              'hover:bg-brand-700 active:scale-95 transition-all',
            )}
          >
            <Plus size={26} strokeWidth={2.6} />
          </Link>
          <span className="text-[11px] font-semibold leading-none text-brand-700">{isAr ? 'جديد' : 'New'}</span>
        </div>}

        {RIGHT_TABS.filter(tab => canAccess(tab.key)).map(tab => <TabLink key={tab.key} tab={tab} />)}

        {/* More — opens the full navigation drawer */}
        <button
          type="button"
          onClick={onMore}
          className="flex flex-col items-center justify-center gap-0.5 min-h-[3.25rem] flex-1 text-slate-400 hover:text-slate-600 transition-colors"
        >
          <Menu size={22} strokeWidth={2} />
          <span className="text-[11px] font-semibold leading-none">{isAr ? 'المزيد' : 'More'}</span>
        </button>
      </div>
    </nav>
  );
}
