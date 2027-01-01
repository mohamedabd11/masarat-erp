'use client';

import { useTranslations, useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { LanguageSwitcher } from './LanguageSwitcher';
import { cn } from '@/lib/utils';
import { Search, Menu, LogOut, User, X, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { NotificationBell } from './NotificationBell';
import { apiFetch } from '@/lib/api-client';
import Link from 'next/link';

const SEARCH_LABELS = {
  bookings: ['الحجوزات', 'Bookings'],
  invoices: ['الفواتير', 'Invoices'],
  accounting: ['قيود اليومية', 'Journal Entries'],
  customers: ['العملاء', 'Customers'],
  suppliers: ['الموردون', 'Suppliers'],
  employees: ['الموظفون', 'Employees'],
};

interface SearchResult {
  id: string;
  section: keyof typeof SEARCH_LABELS;
  number?: string;
  nameAr: string | null;
  nameEn: string | null;
}

interface HeaderProps {
  onMenuToggle?: () => void;
  /** Collapses/expands the desktop sidebar. */
  onSidebarToggle?: () => void;
  sidebarCollapsed?: boolean;
  className?: string;
}

export function Header({ onMenuToggle, onSidebarToggle, sidebarCollapsed, className }: HeaderProps) {
  const t = useTranslations();
  const locale = useLocale();
  const { user, signOut } = useAuth();
  const { isSuperAdmin } = useSubscription();
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen]     = useState(false);
  const [searchQuery, setSearchQuery]   = useState('');
  const [searchResult, setSearchResult] = useState<{ identity: string; query: string; matches: SearchResult[]; error?: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef  = useRef<HTMLDivElement>(null);

  const displayName = user?.displayName ?? user?.email?.split('@')[0] ?? '';
  const router      = useRouter();
  const query = searchQuery.trim();
  const identity = JSON.stringify([user?.agencyId, user?.uid]);
  const result = searchResult?.identity === identity && searchResult.query === query ? searchResult : null;
  const isAr = locale === 'ar';

  useEffect(() => {
    if (!searchOpen || query.length < 2) return;
    const controller = new AbortController();
    const delay = setTimeout(() => {
      apiFetch<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setSearchResult({ identity, query, matches: data.results }); })
        .catch(() => { if (!controller.signal.aborted) setSearchResult({ identity, query, matches: [], error: true }); });
    }, 200);
    return () => { controller.abort(); clearTimeout(delay); };
  }, [searchOpen, query, identity]);

  function resultPath(match: SearchResult) {
    const id = encodeURIComponent(match.id);
    const base = `/${locale}/${match.section}`;
    if (match.section === 'accounting') return `${base}?journal=${id}`;
    return match.section === 'suppliers' || match.section === 'employees' ? `${base}?record=${id}` : `${base}/${id}`;
  }

  function openSearch() {
    setSearchOpen(true);
    setTimeout(() => inputRef.current?.focus(), 50);
  }

  function closeSearch() {
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResult(null);
  }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (result?.matches.length === 1) {
      router.push(resultPath(result.matches[0]!));
      closeSearch();
    }
  }

  // Close on Escape key
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && searchOpen) closeSearch();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [searchOpen]);

  // Close on outside click
  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (searchOpen && wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        closeSearch();
      }
    }
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [searchOpen]);

  return (
    <header
      className={cn(
        'h-16 bg-white border-b border-surface-border',
        'flex items-center gap-2 sm:gap-4 px-3 sm:px-5',
        'flex-shrink-0',
        className
      )}
    >
      {/* Mobile menu toggle — opens the navigation drawer */}
      <button
        onClick={onMenuToggle}
        aria-label={locale === 'ar' ? 'القائمة' : 'Menu'}
        className="lg:hidden p-2 rounded-lg text-content-secondary hover:bg-surface-elevated hover:text-content-primary transition-colors"
      >
        <Menu size={20} />
      </button>

      {/* Desktop sidebar collapse toggle */}
      {onSidebarToggle && (
        <button
          onClick={onSidebarToggle}
          aria-label={locale === 'ar' ? (sidebarCollapsed ? 'توسيع القائمة' : 'طي القائمة') : (sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar')}
          title={locale === 'ar' ? (sidebarCollapsed ? 'توسيع القائمة' : 'طي القائمة') : (sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar')}
          className="hidden lg:inline-flex p-2 rounded-lg text-content-secondary hover:bg-surface-elevated hover:text-content-primary transition-colors"
        >
          {sidebarCollapsed ? <PanelLeftOpen size={20} /> : <PanelLeftClose size={20} />}
        </button>
      )}

      {/* Search — icon button that expands to input */}
      <div ref={wrapRef} className="relative flex items-center">
        {/* Collapsed: circle icon */}
        {!searchOpen && (
          <button
            onClick={openSearch}
            aria-label={locale === 'ar' ? 'بحث' : 'Search'}
            className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-500 hover:text-slate-700 transition-colors"
          >
            <Search size={17} />
          </button>
        )}

        {/* Expanded: animated input */}
        {searchOpen && (
          <form
            onSubmit={handleSearch}
            className="fixed inset-x-3 top-2 z-50 flex items-center gap-2 rounded-lg bg-white p-1 shadow-lg sm:static sm:shadow-none animate-in fade-in slide-in-from-left-2 duration-150"
          >
            <div className="relative">
              <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input
                ref={inputRef}
                type="text"
                value={searchQuery}
                onChange={e => {
                  if (e.target.value.trim() !== query) setSearchResult(null);
                  setSearchQuery(e.target.value);
                }}
                maxLength={100}
                aria-label={isAr ? 'البحث في مسارات' : 'Search Masarat'}
                placeholder={isAr ? 'اسم أو رقم مستند' : 'Name or document number'}
                className={cn(
                  'w-[calc(100vw-5rem)] sm:w-64 rounded-lg border border-slate-200 bg-slate-50',
                  'ps-9 pe-3 py-2 text-sm text-slate-700',
                  'placeholder:text-slate-400',
                  'focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-transparent focus:bg-white',
                  'transition-colors duration-150'
                )}
              />
            </div>
            <button
              type="button"
              onClick={closeSearch}
              aria-label={isAr ? 'إغلاق البحث' : 'Close search'}
              className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
            >
              <X size={15} />
            </button>
          </form>
        )}
        {searchOpen && query.length >= 2 && (
          <div className="absolute start-0 top-full z-40 mt-2 max-h-[60vh] w-64 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-lg sm:w-80">
            {!result || result.error || !result.matches.length ? (
              <p role="status" className="p-2 text-sm text-slate-700">
                {!result ? (isAr ? 'جارٍ البحث…' : 'Searching…') : result.error
                  ? (isAr ? 'تعذّر البحث. أعد إدخال عبارة البحث.' : 'Search failed. Re-enter your query.')
                  : (isAr ? 'لا توجد نتائج' : 'No results')}
              </p>
            ) : Object.entries(SEARCH_LABELS).map(([section, labels]) => {
              const matches = result.matches.filter(match => match.section === section);
              if (!matches.length) return null;
              return <section key={section} className="border-b border-slate-100 py-1 last:border-0">
                <h2 className="px-2 py-1 text-xs font-semibold text-slate-600">{labels[isAr ? 0 : 1]}</h2>
                {matches.map(match => (
                  <Link key={match.id} href={resultPath(match)} onClick={closeSearch} className="block rounded-lg px-2 py-2 text-sm text-slate-900 hover:bg-brand-50 focus-visible:ring-2">
                    {match.number && <bdi className="me-2 font-mono">{match.number}</bdi>}
                    {(isAr ? match.nameAr || match.nameEn : match.nameEn || match.nameAr)}
                  </Link>
                ))}
              </section>;
            })}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 sm:gap-3 ms-auto flex-shrink-0">
        {isSuperAdmin && <Link href={`/${locale}/admin`} className="rounded-lg border border-brand-200 px-2 py-1.5 text-xs font-semibold text-brand-700 max-w-[6.5rem] text-center leading-tight">{isAr ? 'إدارة المنصة' : 'Platform admin'}</Link>}
        <LanguageSwitcher />

        {/* Notifications */}
        <NotificationBell locale={locale} />

        {/* User menu */}
        <div className="relative">
          <button
            onClick={() => setUserMenuOpen(v => !v)}
            aria-label={isAr ? 'قائمة الحساب' : 'Account menu'} aria-expanded={userMenuOpen}
            className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-100 transition-colors min-w-0"
          >
            <div className="w-7 h-7 rounded-full bg-brand-100 flex items-center justify-center flex-shrink-0 overflow-hidden">
              <User size={14} className="text-brand-600" />
            </div>
            <span className="text-xs font-medium text-content-primary hidden sm:block max-w-[200px] break-words leading-tight">
              {displayName}
            </span>
          </button>

          {userMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setUserMenuOpen(false)}
              />
              <div className="absolute end-0 top-full mt-1 w-48 bg-white border border-slate-200 rounded-xl shadow-lg z-20 py-1">
                <div className="px-4 py-2 border-b border-slate-100">
                  <p className="text-xs text-slate-500">{locale === 'ar' ? 'مسجل الدخول بـ' : 'Signed in as'}</p>
                  <p className="text-sm font-medium text-slate-900 break-words">{user?.email}</p>
                </div>
                <button
                  onClick={() => { signOut(); setUserMenuOpen(false); }}
                  className="w-full flex items-center gap-2 px-4 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors"
                >
                  <LogOut size={14} />
                  {t('auth.logout')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
