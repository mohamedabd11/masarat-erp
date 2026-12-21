'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { cn } from '@/lib/utils';
import { MasaratLogo } from '@/components/ui/MasaratLogo';
import { ThemeToggle } from '@/components/layout/ThemeToggle';
import { onDataChange } from '@/lib/data-refresh';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { type FeatureKey } from '@/lib/plan-features';
import { usePersistedState } from '@/hooks/usePersistedState';
import {
  LayoutDashboard, ClipboardList, Users, Plane, Building2, Package,
  Moon, Shield, Stamp, FileText, Receipt, BarChart3, Truck, UserCog,
  Settings, HelpCircle, ChevronDown, Calculator,
  Anchor, Car, Train, Camera, Mountain, Plus, Layers, Landmark, Send, Wallet,
  TrendingDown, TrendingUp, FileSearch, Ticket, ClipboardCheck, UsersRound, LogOut,
} from 'lucide-react';

// ─── Icon map for custom service types ────────────────────────────────────────

export const SERVICE_ICON_MAP: Record<string, React.ReactNode> = {
  plane:     <Plane size={18} />,
  building2: <Building2 size={18} />,
  package:   <Package size={18} />,
  moon:      <Moon size={18} />,
  shield:    <Shield size={18} />,
  stamp:     <Stamp size={18} />,
  anchor:    <Anchor size={18} />,
  car:       <Car size={18} />,
  train:     <Train size={18} />,
  camera:    <Camera size={18} />,
  mountain:  <Mountain size={18} />,
  layers:    <Layers size={18} />,
};

interface CustomServiceType {
  id: string;
  nameAr: string;
  nameEn: string;
  icon: string;
  isActive: boolean;
}

interface NavItem {
  key: string;
  href: string;
  icon: React.ReactNode;
  labelAr: string;
  labelEn: string;
  feature?: FeatureKey;
  /** Agency business-line module that must be enabled for this item to show. */
  moduleId?: string;
}

interface NavGroup {
  key: string;
  labelAr: string;
  labelEn: string;
  items: NavItem[];
}

const SERVICES_GROUP: NavGroup = {
  key: 'services',
  labelAr: 'الخدمات',
  labelEn: 'Services',
  items: [
    { key: 'all_orders', href: '/bookings',  icon: <ClipboardList size={18} />, labelAr: 'كل الحجوزات',   labelEn: 'All Bookings',  feature: 'bookings' },
    { key: 'quotes',     href: '/quotes',    icon: <Send size={18} />,          labelAr: 'عروض الأسعار',  labelEn: 'Quotations',    feature: 'quotes' },
    { key: 'flights',    href: '/flights',   icon: <Plane size={18} />,         labelAr: 'طيران',         labelEn: 'Flights',       feature: 'tickets',  moduleId: 'flights' },
    { key: 'pnr',        href: '/pnr',       icon: <FileSearch size={18} />,    labelAr: 'سجلات PNR',     labelEn: 'PNR Records',   feature: 'pnr' },
    { key: 'tickets',    href: '/tickets',   icon: <Ticket size={18} />,        labelAr: 'التذاكر',       labelEn: 'Tickets',       feature: 'tickets' },
    { key: 'hotels',     href: '/hotels',    icon: <Building2 size={18} />,     labelAr: 'فنادق',         labelEn: 'Hotels',        feature: 'bookings', moduleId: 'hotels' },
    { key: 'packages',   href: '/packages',  icon: <Package size={18} />,       labelAr: 'باقات سياحية',  labelEn: 'Packages',      feature: 'bookings', moduleId: 'packages' },
    { key: 'umrah',      href: '/umrah',        icon: <Moon size={18} />,        labelAr: 'عمرة وحج',         labelEn: 'Umrah & Hajj',   feature: 'bookings', moduleId: 'umrah' },
    { key: 'group_trips', href: '/group-trips', icon: <UsersRound size={18} />, labelAr: 'رحلات المجموعات',  labelEn: 'Group Trips',    feature: 'bookings' },
    { key: 'insurance',  href: '/insurance', icon: <Shield size={18} />,        labelAr: 'تأمين',         labelEn: 'Insurance',     feature: 'bookings', moduleId: 'insurance' },
    { key: 'visas',      href: '/visas',     icon: <Stamp size={18} />,         labelAr: 'تأشيرات',       labelEn: 'Visas',         feature: 'bookings', moduleId: 'visas' },
  ],
};

const FINANCE_GROUP: NavGroup = {
  key: 'finance',
  labelAr: 'المالية',
  labelEn: 'Finance',
  items: [
    { key: 'invoices',          href: '/invoices',          icon: <FileText size={18} />,     labelAr: 'الفواتير',           labelEn: 'Invoices',          feature: 'invoices' },
    { key: 'payments',          href: '/payments',          icon: <Receipt size={18} />,      labelAr: 'المدفوعات',          labelEn: 'Payments',          feature: 'payments' },
    { key: 'receipt_vouchers',  href: '/receipt-vouchers',  icon: <TrendingUp size={18} />,   labelAr: 'سندات القبض',        labelEn: 'Receipt Vouchers',  feature: 'receipt_vouchers' },
    { key: 'supplier_payments', href: '/supplier-payments', icon: <TrendingDown size={18} />, labelAr: 'سندات الصرف',        labelEn: 'Payment Vouchers',  feature: 'supplier_payments' },
    { key: 'cheques',           href: '/cheques',           icon: <Landmark size={18} />,     labelAr: 'الشيكات',            labelEn: 'Cheques',           feature: 'cheques' },
    { key: 'banking',           href: '/banking',           icon: <Wallet size={18} />,       labelAr: 'البنوك والصناديق',   labelEn: 'Banks & Cash',      feature: 'banking' },
    { key: 'accounting',        href: '/accounting',        icon: <Calculator size={18} />,   labelAr: 'المحاسبة',           labelEn: 'Accounting',        feature: 'accounting' },
  ],
};

const MANAGEMENT_GROUP: NavGroup = {
  key: 'management',
  labelAr: 'الإدارة',
  labelEn: 'Management',
  items: [
    { key: 'customers',  href: '/customers',  icon: <Users size={18} />,          labelAr: 'العملاء',          labelEn: 'Customers',   feature: 'customers' },
    { key: 'suppliers',  href: '/suppliers',  icon: <Truck size={18} />,          labelAr: 'الموردين',         labelEn: 'Suppliers',   feature: 'suppliers' },
    { key: 'employees',  href: '/employees',  icon: <UserCog size={18} />,        labelAr: 'إدارة الموظفين',   labelEn: 'Employees',   feature: 'employees' },
    { key: 'reports',    href: '/reports',    icon: <BarChart3 size={18} />,      labelAr: 'التقارير',         labelEn: 'Reports',     feature: 'reports' },
    { key: 'audit_log',  href: '/audit-log',  icon: <ClipboardCheck size={18} />, labelAr: 'سجل المراجعة',     labelEn: 'Audit Log',   feature: 'audit_logs' },
  ],
};

const BOTTOM_ITEMS: NavItem[] = [
  { key: 'settings', feature: 'settings', href: '/settings', icon: <Settings size={18} />,   labelAr: 'الإعدادات', labelEn: 'Settings' },
  { key: 'help',     href: '/help',     icon: <HelpCircle size={18} />, labelAr: 'المساعدة',  labelEn: 'Help' },
];

const NAV_GROUPS: NavGroup[] = [SERVICES_GROUP, FINANCE_GROUP, MANAGEMENT_GROUP];

// Collapsible-group state on first visit (no saved preference yet): Services
// open (the day-to-day workflow), Finance/Management collapsed to cut the
// initial list from ~26 rows to ~14. Persisted per-group after that.
const DEFAULT_EXPANDED_GROUPS: Record<string, boolean> = {
  services:   true,
  finance:    false,
  management: false,
};

interface SidebarProps {
  collapsed?: boolean;
  onClose?: () => void;
}

export function Sidebar({ collapsed = false, onClose }: SidebarProps) {
  const locale = useLocale();
  const pathname = usePathname();
  const isAr = locale === 'ar';
  const { user, signOut } = useAuth();
  const agencyId = user?.agencyId ?? null;
  const { canAccess, isLoading, moduleEnabled } = useSubscription();
  const canBook = !isLoading && canAccess('bookings');
  const [customTypeState, setCustomTypeState] = useState<{ agencyId: string; types: CustomServiceType[] } | null>(null);
  const customTypes = canBook && customTypeState?.agencyId === agencyId ? customTypeState.types : [];
  const [expandedGroups, setExpandedGroups] = usePersistedState('masarat:sidebar:groups', DEFAULT_EXPANDED_GROUPS);

  useEffect(() => {
    if (!agencyId || !canBook) return;
    const sourceAgencyId = agencyId;

    let cancelled = false;
    let request = 0;
    async function load() {
      const current = ++request;
      try {
        const { apiFetch } = await import('@/lib/api-client');
        const data = await apiFetch<{ serviceTypes: CustomServiceType[] }>('/api/service-types', { cache: 'no-store' });
        if (!cancelled && current === request) setCustomTypeState({ agencyId: sourceAgencyId, types: data.serviceTypes.filter(service => service.isActive !== false) });
      } catch { /* silently ignore */ }
    }
    void load();
    const unsubscribe = onDataChange('service-types', () => void load());
    return () => { cancelled = true; unsubscribe(); };
  }, [agencyId, canBook]);

  function isActive(href: string): boolean {
    const fullHref = `/${locale}${href}`;
    if (href === '/bookings') return pathname === fullHref;
    return pathname === fullHref || pathname.startsWith(fullHref + '/');
  }

  function buildHref(path: string): string {
    return `/${locale}${path}`;
  }

  // If the active page lives in a collapsed group, reveal it so the highlighted
  // item stays visible. After that, the user's manual toggle is respected.
  useEffect(() => {
    const activeGroup = NAV_GROUPS.find(g => g.items.some(item => isActive(item.href)));
    if (activeGroup && expandedGroups[activeGroup.key] === false) {
      setExpandedGroups(prev => ({ ...prev, [activeGroup.key]: true }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Icon-only rail (collapsed) always shows every item, flattened with
  // separators — group accordions only apply to the full-width sidebar.
  function isGroupExpanded(key: string): boolean {
    return collapsed || (expandedGroups[key] ?? true);
  }

  // Item count shown next to a collapsed group's header, after feature-gating
  // (and including dynamic custom service types for the Services group).
  function itemVisible(item: NavItem): boolean {
    if (item.feature && (isLoading || !canAccess(item.feature))) return false;
    if (item.moduleId && !moduleEnabled(item.moduleId)) return false;
    return true;
  }

  function visibleItemCount(group: NavGroup): number {
    const base = group.items.filter(itemVisible).length;
    return group.key === 'services' ? base + customTypes.length : base;
  }

  function NavLink({ item, active }: { item: NavItem; active: boolean }) {
    // Hidden when the agency disabled the feature, or the business-line module is off.
    if (!itemVisible(item)) return null;

    return (
      <Link
        href={buildHref(item.href)}
        title={collapsed ? (isAr ? item.labelAr : item.labelEn) : undefined}
        onClick={() => onClose?.()}
        className={cn(
          'flex items-center rounded-xl transition-all duration-150 text-sm font-medium',
          collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2.5',
          active
            ? 'bg-brand-600 text-white shadow-sm'
            : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
        )}
      >
        <span className={cn('flex-shrink-0', active ? 'text-white' : '')}>{item.icon}</span>
        {!collapsed && (
          <span className="truncate flex-1">{isAr ? item.labelAr : item.labelEn}</span>
        )}
      </Link>
    );
  }

  const groups = NAV_GROUPS.filter(group => group.items.some(itemVisible) || (group.key === 'services' && customTypes.length > 0));

  return (
    <aside
      className={cn(
        'flex flex-col h-full max-h-[100dvh] min-h-0 border-e border-surface-border',
        'transition-all duration-300 ease-in-out backdrop-blur-xl',
        collapsed ? 'w-16' : 'w-64',
      )}
      style={{ background: 'linear-gradient(180deg, var(--sidebar-from) 0%, var(--sidebar-to) 120px)' }}
    >
      {/* Logo — collapse/expand is controlled from the top bar (Header). */}
      <div className={cn(
        'flex items-center justify-center flex-shrink-0 border-b border-surface-border',
        collapsed ? 'h-16 px-2' : 'h-32 px-6',
      )}>
        {collapsed
          ? <MasaratLogo size={42} variant="icon" alt={isAr ? 'مسارات' : 'Masarat'} />
          : <MasaratLogo size={110} variant="full" alt={isAr ? 'مسارات — نظام إدارة وكالات السفر' : 'Masarat — Travel Agency ERP'} />
        }
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto py-3 scrollbar-thin">
        {/* Dashboard — no group header */}
        <div className="px-3 mb-2">
          <NavLink
            item={{ key: 'dashboard', href: '/dashboard', icon: <LayoutDashboard size={18} />, labelAr: 'لوحة التحكم', labelEn: 'Dashboard' }}
            active={isActive('/dashboard')}
          />
        </div>

        {groups.map((group, gi) => {
          const expanded = isGroupExpanded(group.key);
          return (
          <div key={group.key} className={cn('px-3', gi < groups.length - 1 ? 'mb-3' : '')}>
            {/* Group label — toggles the accordion when the sidebar is expanded */}
            {!collapsed ? (
              <div className="flex items-center gap-1 px-1 pt-2 pb-1.5">
                <button
                  type="button"
                  onClick={() => setExpandedGroups(prev => ({ ...prev, [group.key]: !expanded }))}
                  aria-expanded={expanded}
                  className="flex-1 flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-bold uppercase text-slate-500 hover:text-slate-700 hover:bg-slate-100 active:scale-[0.97] select-none transition-all duration-150"
                >
                  <ChevronDown
                    size={14}
                    className={cn('flex-shrink-0 transition-transform duration-200', !expanded && '-rotate-90')}
                  />
                  <span className="truncate">{isAr ? group.labelAr : group.labelEn}</span>
                  <span className="text-slate-400 font-normal normal-case text-[11px]">
                    ({visibleItemCount(group)})
                  </span>
                </button>
                {group.key === 'services' && !isLoading && canAccess('settings') && (
                  <Link
                    href={buildHref('/settings?tab=service_types')}
                    title={isAr ? 'إضافة خدمة مخصصة' : 'Add service type'}
                    className="p-0.5 rounded text-slate-300 hover:text-brand-500 hover:bg-brand-50 transition-colors flex-shrink-0"
                  >
                    <Plus size={12} />
                  </Link>
                )}
              </div>
            ) : (
              gi > 0 && <div className="my-2 border-t border-slate-100 mx-2" />
            )}

            {expanded && (
            <ul className="space-y-0.5">
              {group.items.map(item => (
                <li key={item.key}>
                  <NavLink item={item} active={isActive(item.href)} />
                </li>
              ))}

              {/* Custom service types appended to Services group */}
              {group.key === 'services' && customTypes.map(ct => {
                const ctHref = `/services/${ct.id}`;
                const active = pathname.startsWith(`/${locale}${ctHref}`);
                return (
                  <li key={ct.id}>
                    <Link
                      href={buildHref(ctHref)}
                      title={collapsed ? (isAr ? ct.nameAr : ct.nameEn) : undefined}
                      onClick={onClose}
                      className={cn(
                        'flex items-center rounded-lg transition-colors duration-150 text-sm font-medium',
                        collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2',
                        active
                          ? 'bg-brand-50 text-brand-700'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                      )}
                    >
                      <span className={cn('flex-shrink-0', active ? 'text-brand-600' : '')}>
                        {SERVICE_ICON_MAP[ct.icon] ?? <Layers size={18} />}
                      </span>
                      {!collapsed && (
                        <span className="truncate">{isAr ? ct.nameAr : ct.nameEn}</span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
            )}
          </div>
          );
        })}

        {/* Bottom items inside nav — eliminates mobile gap */}
        <div className="px-3 mt-3 pt-3 border-t border-surface-border space-y-0.5">
          {BOTTOM_ITEMS.filter(itemVisible).map(item => (
            <Link
              key={item.key}
              href={buildHref(item.href)}
              onClick={onClose}
              className={cn(
                'flex items-center rounded-lg transition-colors duration-150 text-sm font-medium',
                collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3 py-2.5',
                isActive(item.href)
                  ? 'bg-brand-50 text-brand-700'
                  : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700',
              )}
            >
              {item.icon}
              {!collapsed && <span>{isAr ? item.labelAr : item.labelEn}</span>}
            </Link>
          ))}

          {/* Theme switcher (system / light / dark) */}
          <ThemeToggle collapsed={collapsed} />
          {!collapsed && process.env.NEXT_PUBLIC_MASARAT_BUILD_ID && (
            <p className="px-3 py-2 text-xs text-slate-500">
              {isAr ? 'معرّف النسخة' : 'Build ID'} <bdi className="break-all">{process.env.NEXT_PUBLIC_MASARAT_BUILD_ID}</bdi>
            </p>
          )}
        </div>
      </nav>
      <div className="shrink-0 border-t border-surface-border p-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
        <button type="button" onClick={async () => { await signOut(); onClose?.(); }}
          title={isAr ? 'تسجيل الخروج' : 'Sign out'}
          className={cn('flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-sm text-red-700 hover:bg-red-50', collapsed && 'justify-center')}>
          <LogOut size={18} />{!collapsed && <span>{isAr ? 'تسجيل الخروج' : 'Sign out'}</span>}
        </button>
      </div>
    </aside>
  );
}
