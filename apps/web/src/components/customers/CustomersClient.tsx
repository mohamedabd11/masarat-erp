'use client';

import { MetricInfo } from '@/components/ui/ReportDisclosure';
import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import type { Customer } from '@/lib/schema';
import { Card } from '@/components/ui/Card';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { MobileList, MobileListItem, MobileItemHeader, MobileItemFooter } from '@/components/ui/MobileList';
import { formatCurrency, formatCount } from '@/lib/utils';
import { cn } from '@/lib/utils';
import {
  Users, Search, X, Plus, Phone, Mail, TrendingUp,
  Star, Crown, Award, ChevronRight, BookOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';

interface CustomerWithStats extends Customer {
  bookingCount:      number;
  totalSpentHalalas: number;
}

interface CustomersClientProps { locale: string }
type TierFilter = 'all' | 'standard' | 'silver' | 'gold' | 'platinum';
type SortKey    = 'newest' | 'bookings' | 'spent';

const TIER_META: Record<string, { ar: string; en: string; bg: string; text: string; icon: typeof Star; border: string }> = {
  standard: { ar: 'عادي',    en: 'Standard', bg: 'bg-slate-100',  text: 'text-slate-600',  icon: Users,  border: 'border-slate-300' },
  silver:   { ar: 'فضي',     en: 'Silver',   bg: 'bg-slate-200',  text: 'text-slate-700',  icon: Award,  border: 'border-slate-400' },
  gold:     { ar: 'ذهبي',    en: 'Gold',     bg: 'bg-amber-100',  text: 'text-amber-700',  icon: Star,   border: 'border-amber-400' },
  platinum: { ar: 'بلاتيني', en: 'Platinum', bg: 'bg-indigo-100', text: 'text-indigo-700', icon: Crown,  border: 'border-indigo-400' },
};

function initials(name: string): string {
  return name.split(' ').slice(0, 2).map(w => w[0]).join('').toUpperCase();
}

function avatarColor(id: string): string {
  const colors = ['bg-brand-500', 'bg-emerald-500', 'bg-amber-500', 'bg-purple-500', 'bg-sky-500', 'bg-rose-500'];
  return colors[id.charCodeAt(0) % colors.length]!;
}

export function CustomersClient({ locale }: CustomersClientProps) {
  const isAr      = locale === 'ar';
  const fmtLocale = isAr ? 'ar-SA' : 'en-SA';
  const { user }  = useAuth();
  const { canWrite } = useSubscription();

  const [customers, setCustomers]   = useState<CustomerWithStats[]>([]);
  const [loading, setLoading]       = useState(true);
  const [loadError, setLoadError]    = useState(false);
  const [reload, setReload]         = useState(0);
  const [showInactive, setShowInactive] = useState(false);
  const [search, setSearch]         = useState('');
  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [sort, setSort]             = useState<SortKey>('newest');

  const [query,setQuery] = useState('');
  const [pagination,setPagination] = useState<{page:number;total:number;totalPages:number}|null>(null);
  const [summary,setSummary] = useState<{total:number;active:number;totalSpentHalalas:number;averageSpentHalalas:number}|null>(null);
  const [dataScope,setDataScope] = useState('');
  const [loadingMore,setLoadingMore] = useState(false);
  const generation = useRef(0), more = useRef<AbortController|null>(null);
  const scope = JSON.stringify([user?.uid,user?.agencyId,user?.claims.role,showInactive,query,tierFilter,sort,reload]);
  const params = new URLSearchParams({showAll:String(showInactive),q:query,tier:tierFilter,sort,limit:'50'}).toString();
  type Page = {customers:CustomerWithStats[];pagination?:{page:number;total:number;totalPages:number};summary?:{total:number;active:number;totalSpentHalalas:number;averageSpentHalalas:number}};
  useEffect(()=>{const timer=setTimeout(()=>setQuery(search),250);return()=>clearTimeout(timer)},[search]);
  useEffect(()=>{
    const ticket=++generation.current,controller=new AbortController();more.current?.abort();more.current=null;
    setCustomers([]);setSummary(null);setPagination(null);setLoadError(false);setLoadingMore(false);
    if(!user?.agencyId){setLoading(false);setDataScope(scope);return;}
    setLoading(true);
    apiFetch<Page>(`/api/customers?${params}`,{signal:controller.signal}).then(d=>{
      if(ticket!==generation.current||controller.signal.aborted)return;
      setCustomers(d.customers);setPagination(d.pagination??{page:1,total:d.customers.length,totalPages:1});setSummary(d.summary??null);setDataScope(scope);
    }).catch(()=>{if(ticket===generation.current&&!controller.signal.aborted){setLoadError(true);setDataScope(scope)}})
      .finally(()=>{if(ticket===generation.current&&!controller.signal.aborted)setLoading(false)});
    return()=>{controller.abort();more.current?.abort();generation.current=ticket+1;};
  },[scope,params,user?.agencyId]);
  async function loadMore(){
    if(more.current||!pagination||pagination.page>=pagination.totalPages||dataScope!==scope)return;
    const controller=new AbortController(),ticket=generation.current;more.current=controller;setLoadingMore(true);setLoadError(false);
    try{
      const data=await apiFetch<Page>(`/api/customers?${params}&page=${pagination.page+1}`,{signal:controller.signal});
      if(ticket!==generation.current||controller.signal.aborted)return;
      setCustomers(old=>{const ids=new Set(old.map(c=>c.id));return [...old,...data.customers.filter(c=>!ids.has(c.id))]});
      setPagination(data.pagination??null);setSummary(data.summary??null);
    }catch{if(ticket===generation.current&&!controller.signal.aborted)setLoadError(true)}
    finally{if(more.current===controller){more.current=null;setLoadingMore(false)}}
  }
  const visible = dataScope===scope;
  const filtered = visible ? customers : [];
  const total = visible ? summary?.total??pagination?.total??customers.length : 0;
  const totalSpent = visible ? summary?.totalSpentHalalas??customers.reduce((s,c)=>s+c.totalSpentHalalas,0) : 0;
  const vipCount = visible ? summary?.active??customers.filter(c=>c.isActive).length : 0;
  const avgSpend = visible ? summary?.averageSpentHalalas??(total?totalSpent/total:0) : 0;

  return (
    <div className="space-y-5">

      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-slate-900">{isAr ? 'العملاء' : 'Customers'}</h1>
          <p className="text-slate-500 text-sm mt-0.5">{isAr ? 'إدارة بيانات العملاء وتاريخ تعاملاتهم' : 'Manage customer profiles and booking history'}</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={showInactive} onChange={event => setShowInactive(event.target.checked)} />
          {isAr ? 'إظهار العملاء المعطّلين' : 'Show inactive customers'}
        </label>
        {canWrite('customers') && <Link href={`/${locale}/customers/new`}>
          <Button size="sm"><Plus size={15} />{isAr ? 'عميل جديد' : 'New Customer'}</Button>
        </Link>}
      </div>

      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        {loading || !visible || search !== query ? [0,1,2,3].map(i => <div key={i} role="status" aria-label={isAr ? 'جارٍ التحميل…' : 'Loading…'} className="h-28 rounded-xl bg-slate-100 animate-pulse" />) : [
          { icon: Users,     bg: 'bg-brand-50',   color: 'text-brand-600',   accent: 'border-brand-500',   label: isAr ? 'العملاء المطابقون للمرشحات' : 'Customers matching filters', value: formatCount(total, fmtLocale) },
          { icon: Crown,     bg: 'bg-amber-50',   color: 'text-amber-600',   accent: 'border-amber-500',   label: isAr ? 'العملاء النشطون' : 'Active Customers',   value: formatCount(vipCount, fmtLocale) },
          { icon: TrendingUp,bg: 'bg-emerald-50', color: 'text-emerald-600', accent: 'border-emerald-500', label: isAr ? 'قيمة الحجوزات غير الملغاة' : 'Non-cancelled Booking Value',   value: formatCurrency(totalSpent, fmtLocale) },
          { icon: BookOpen,  bg: 'bg-sky-50',     color: 'text-sky-600',     accent: 'border-sky-500',     label: isAr ? 'متوسط قيمة الحجوزات لكل عميل' : 'Average Booking Value per Customer',     value: formatCurrency(avgSpend, fmtLocale) },
        ].map(k => (
          <div key={k.label} className={cn('bg-white rounded-xl border border-slate-200 shadow-sm p-4 border-s-4', k.accent)}>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-widest text-slate-400 mb-1">{k.label}</p>
                <p className="text-xl font-extrabold text-slate-900 tabular-nums">{k.value}</p>
              </div>
              <div className={cn('p-2.5 rounded-xl', k.bg)}>
                <k.icon size={18} className={k.color} strokeWidth={2} />
              </div>
            </div>
          </div>
        ))}
      </div>

      <MetricInfo isAr={isAr}><p className="text-xs text-slate-500">{isAr
        ? 'مقاييس القائمة تشمل الحجوزات غير الملغاة فقط. المتوسط = قيمتها ÷ عدد العملاء في نتائج الفلتر، بما فيهم من لا حجوزات لهم. هذه قيم حجوزات وليست صافي الفواتير أو المحصّل النقدي.'
        : 'Directory metrics include only non-cancelled bookings. Average = booking value ÷ all customers matching the filters, including those with no bookings. These are booking values, not net invoices or cash collected.'}</p></MetricInfo>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex gap-1 overflow-x-auto pb-px flex-1">
          {(['all', 'standard'] as TierFilter[]).map(tier => {
            const label = tier === 'all' ? { ar: 'الكل', en: 'All' } : { ar: TIER_META[tier]!.ar, en: TIER_META[tier]!.en };
            const count = total;
            return (
              <button key={tier} onClick={() => setTierFilter(tier)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium whitespace-nowrap transition-colors',
                  tierFilter === tier ? 'bg-brand-600 text-white shadow-sm' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50',
                )}>
                {isAr ? label.ar : label.en}
                <span className={cn('text-[11px] font-bold px-1.5 py-0.5 rounded-full',
                  tierFilter === tier ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500')}>{loading || !visible || search !== query ? '…' : count}</span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2 min-w-0">
          <div className="relative min-w-0 flex-1 sm:flex-none">
            <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
            <input aria-label={isAr?'البحث في جميع العملاء':'Search all customers'} type="search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder={isAr ? 'ابحث...' : 'Search...'}
              className="rounded-xl border border-slate-200 bg-white ps-9 pe-9 py-2 text-sm w-full sm:w-56 focus:outline-none focus:ring-2 focus:ring-brand-500" />
            {search && <button aria-label={isAr ? 'مسح البحث' : 'Clear search'} onClick={() => setSearch('')} className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"><X size={13} /></button>}
          </div>
          <select aria-label={isAr?'ترتيب العملاء':'Sort customers'} value={sort} onChange={e => setSort(e.target.value as SortKey)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-brand-500">
            <option value="newest">{isAr ? 'الأحدث' : 'Newest'}</option>
            <option value="bookings">{isAr ? 'الأكثر حجزًا (غير الملغاة)' : 'Most Non-cancelled Bookings'}</option>
            <option value="spent">{isAr ? 'الأعلى قيمة حجوزات' : 'Highest Booking Value'}</option>
          </select>
        </div>
      </div>

      {loadError && <div role="alert" className="flex flex-wrap gap-3 text-sm text-red-700"><p>{isAr?'تعذّر تحميل العملاء':'Unable to load customers'}</p><Button variant="outline" onClick={()=>{if(filtered.length)void loadMore();else setReload(v=>v+1)}}>{isAr?'إعادة المحاولة':'Retry'}</Button></div>}
      {loading || !visible || search !== query ? <div role="status" className="flex justify-center py-12"><Spinner size="lg" /></div> : filtered.length === 0 ? (
        <EmptyState icon={<Users size={48} />}
          title={search || tierFilter !== 'all' ? (isAr ? 'لا توجد نتائج' : 'No results') : (isAr ? 'لا يوجد عملاء' : 'No customers')}
          description={search || tierFilter !== 'all' ? (isAr ? 'جرّب تغيير البحث أو الفلتر' : 'Try changing the search or filter') : (isAr ? 'أضف أول عميل للبدء' : 'Add your first customer to get started')} />
      ) : (
        <Card padding="none">
          {/* Mobile cards */}
          <MobileList>
            {filtered.map(c => {
              const name = isAr ? (c.nameAr ?? '') : (c.nameEn ?? c.nameAr ?? '');
              return (
                <MobileListItem key={c.id} href={`/${locale}/customers/${c.id}`}>
                  <MobileItemHeader>
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={cn('w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0', avatarColor(c.id))}>
                        {initials(name || 'U')}
                      </div>
                      <p className="text-sm font-semibold text-slate-900 truncate">{name || '—'}{!c.isActive && <span className="ms-2 text-xs text-slate-500">{isAr ? 'معطّل' : 'Inactive'}</span>}</p>
                    </div>
                    <span className="text-sm font-bold tabular-nums text-slate-900 flex-shrink-0">
                      {formatCurrency(c.totalSpentHalalas, fmtLocale)}
                    </span>
                  </MobileItemHeader>
                  <MobileItemFooter>
                    <span className="text-xs text-slate-400 inline-flex items-center gap-1.5">
                      {c.phone ? <span dir="ltr">{c.phone}</span> : <span>{c.nationality === 'SA' && isAr ? 'السعودية' : c.nationality ?? '—'}</span>}
                    </span>
                    <span className="text-xs text-slate-500">
                      {formatCount(c.bookingCount, fmtLocale)} {isAr ? 'حجز غير ملغى' : 'non-cancelled bookings'}
                    </span>
                  </MobileItemFooter>
                </MobileListItem>
              );
            })}
          </MobileList>

          {/* Desktop table */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-surface-border bg-slate-50/60">
                  <th className="text-start ps-6 pe-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'العميل' : 'Customer'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden sm:table-cell">{isAr ? 'التواصل' : 'Contact'}</th>
                  <th className="text-start px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden md:table-cell">{isAr ? 'الجنسية' : 'Nationality'}</th>
                  <th className="text-end px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider hidden lg:table-cell">{isAr ? 'حجوزات غير ملغاة' : 'Non-cancelled Bookings'}</th>
                  <th className="text-end px-3 py-3.5 text-xs font-bold text-slate-500 uppercase tracking-wider">{isAr ? 'قيمة الحجوزات غير الملغاة' : 'Non-cancelled Booking Value'}</th>
                  <th className="text-end pe-5 px-3 py-3.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-border">
                {filtered.map(c => {
                  const name = isAr ? (c.nameAr ?? '') : (c.nameEn ?? c.nameAr ?? '');
                  const meta = TIER_META['standard']!;
                  const TierIcon = meta.icon;
                  return (
                    <tr key={c.id} className="hover:bg-slate-50/60 transition-colors group">
                      <td className="ps-6 pe-3 py-4">
                        <div className="flex items-center gap-3">
                          <div className={cn('w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0', avatarColor(c.id))}>
                            {initials(name || 'U')}
                          </div>
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{name || '—'}{!c.isActive && <span className="ms-2 text-xs text-slate-500">{isAr ? 'معطّل' : 'Inactive'}</span>}</p>

                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-4 hidden sm:table-cell">
                        <div className="space-y-1">
                          {c.phone && (
                            <div className="flex items-center gap-1.5 text-sm text-slate-600">
                              <Phone size={12} className="text-slate-400 flex-shrink-0" />
                              <span dir="ltr">{c.phone}</span>
                            </div>
                          )}
                          {c.email && (
                            <div className="flex items-center gap-1.5 text-xs text-slate-400">
                              <Mail size={11} className="text-slate-300 flex-shrink-0" />
                              <span className="truncate max-w-[140px]">{c.email}</span>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-4 hidden md:table-cell">
                        <span className="text-sm text-slate-600">{c.nationality === 'SA' && isAr ? 'السعودية' : c.nationality ?? '—'}</span>
                      </td>
                      <td className="px-3 py-4 text-end hidden lg:table-cell">
                        <span className="text-sm font-semibold text-slate-900 tabular-nums">
                          {formatCount(c.bookingCount, fmtLocale)}
                        </span>
                      </td>
                      <td className="px-3 py-4 text-end">
                        <span className="text-sm font-bold tabular-nums text-slate-900">
                          {formatCurrency(c.totalSpentHalalas, fmtLocale)}
                        </span>
                      </td>
                      <td className="pe-5 px-3 py-4 text-end">
                        <div className="flex items-center justify-end gap-2">
                          {canWrite('bookings') && <Link href={`/${locale}/bookings/new?customerId=${c.id}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-brand-50 text-brand-700 text-xs font-semibold hover:bg-brand-100 transition-colors">
                            <Plus size={11} />
                            {isAr ? 'خدمة جديدة' : 'New service'}
                          </Link>}
                          <Link href={`/${locale}/customers/${c.id}`} aria-label={isAr ? `فتح سجل العميل ${c.nameAr}` : `Open customer ${c.nameEn || c.nameAr}`}
                            className="p-2.5 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-700 transition-colors">
                            <ChevronRight size={15} />
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="px-6 py-3 border-t border-surface-border">
            <span className="text-xs text-slate-400">
              {isAr
                ? `${formatCount(filtered.length, fmtLocale)} من ${formatCount(total, fmtLocale)} عميل`
                : `${filtered.length} of ${total} customers`}
            </span>
            {pagination && pagination.page<pagination.totalPages && <Button variant="ghost" disabled={loadingMore} onClick={()=>void loadMore()}>{loadingMore?<Spinner size="sm"/>:isAr?'تحميل المزيد':'Load more'}</Button>}
          </div>
        </Card>
      )}
    </div>
  );
}
