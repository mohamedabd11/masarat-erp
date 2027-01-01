'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@masarat/firebase';
import { onDataChange } from '@/lib/data-refresh';
import { apiFetch } from '@/lib/api-client';
import { useSubscription } from '@/providers/SubscriptionProvider';
import { StatsCard } from '@/components/dashboard/StatsCard';
import { Button } from '@/components/ui/Button';
import { formatCurrency, formatCount } from '@/lib/utils';
import { TrendingUp, CheckCircle2, Wallet, Receipt } from 'lucide-react';

interface DashboardStatsData {
  monthRevenue:       number; // IFRS 15 commission revenue from journal entries
  monthGrossBookings: number; // total customer billing (management KPI)
  revenueBridge?: { invoiceDifferenceHalalas: number; manualRevenueHalalas: number; otherRevenueHalalas: number };
  monthVat:           number;
  activeBookings:     number;
  pendingBookings:    number;
  arOutstanding:      number;
}

export function DashboardStats({ locale }: { locale: string }) {
  const { user } = useAuth();
  const { canAccess } = useSubscription();
  const isAr     = locale === 'ar';
  const loc2     = isAr ? 'ar-SA' : 'en-SA';

  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => onDataChange('finance', () => setReload(value => value + 1)), []);
  const [stats, setStats]     = useState<DashboardStatsData>({
    monthRevenue: 0, monthGrossBookings: 0, monthVat: 0,
    activeBookings: 0, pendingBookings: 0, arOutstanding: 0,
  });

  useEffect(() => {
    if (!user?.agencyId) return;
    setLoading(true);
    setFailed(false);
    let cancelled = false;
    apiFetch<{ stats: DashboardStatsData }>('/api/dashboard/stats')
      .then(d => { if (!cancelled) setStats(d.stats); })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [user?.agencyId, reload]);

  if (loading) {
    return (
      <div className={`grid grid-cols-1 sm:grid-cols-2 ${canAccess('bookings') ? 'xl:grid-cols-4' : 'xl:grid-cols-3'} gap-3 sm:gap-4`}>
        {[0, 1, 2, 3].map(i => (
          <div key={i} className="animate-pulse h-24 sm:h-28 bg-slate-100 rounded-xl border-s-4 border-slate-200" />
        ))}
      </div>
    );
  }
  if (failed) return <div role="alert" className="rounded-lg border border-red-200 p-4 text-sm text-red-700">
    <p>{isAr ? 'تعذّر تحميل مؤشرات لوحة التحكم' : 'Unable to load dashboard metrics'}</p>
    <Button variant="outline" size="sm" className="mt-2" onClick={() => setReload(value => value + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
  </div>;

  return (
    <div className={`grid grid-cols-1 sm:grid-cols-2 ${canAccess('bookings') ? 'xl:grid-cols-4' : 'xl:grid-cols-3'} gap-3 sm:gap-4`}>
      {/*
       * Commission revenue (IFRS 15 agent model) — matches قائمة الدخل.
       * Subtitle shows gross bookings (حجم الأعمال) as a management indicator.
       */}
      <StatsCard
        title={isAr ? 'إيرادات الشهر' : 'Monthly revenue'}
        value={formatCurrency(stats.monthRevenue, loc2)}
        icon={TrendingUp}
        iconBg="bg-brand-50"
        iconColor="text-brand-600"
        accentColor="border-brand-500"
        subtitle={isAr
          ? `صافي الفواتير دون الضريبة · ${formatCurrency(stats.monthGrossBookings, loc2)}`
          : `Net invoiced before VAT · ${formatCurrency(stats.monthGrossBookings, loc2)}`}
        description={stats.revenueBridge ? (isAr
          ? `الإيرادات المعترف بها من القيود المحاسبية المرحّلة. يُطرح من صافي الفواتير فرق الفوترة عن الإيراد المرحّل (${formatCurrency(stats.revenueBridge.invoiceDifferenceHalalas, loc2)})، وتُضاف القيود اليدوية (${formatCurrency(stats.revenueBridge.manualRevenueHalalas, loc2)}) والإيرادات الأخرى (${formatCurrency(stats.revenueBridge.otherRevenueHalalas, loc2)}).`
          : `Recognized revenue from posted journals. Less billing-to-revenue difference (${formatCurrency(stats.revenueBridge.invoiceDifferenceHalalas, loc2)}), plus manual (${formatCurrency(stats.revenueBridge.manualRevenueHalalas, loc2)}) and other revenue (${formatCurrency(stats.revenueBridge.otherRevenueHalalas, loc2)}).`) : undefined}
      />
      <StatsCard
        title={isAr ? 'صافي ضريبة المخرجات' : 'Net Output VAT'}
        value={formatCurrency(stats.monthVat, loc2)}
        icon={Receipt}
        iconBg="bg-amber-50"
        iconColor="text-amber-600"
        accentColor="border-amber-500"
        subtitle={isAr ? 'هذا الشهر؛ قبل خصم ضريبة المدخلات' : 'This month; before input VAT'}
      />
      {canAccess('bookings') && <StatsCard
        title={isAr ? 'خدمات نشطة' : 'Active Services'}
        value={formatCount(stats.activeBookings, loc2)}
        icon={CheckCircle2}
        iconBg="bg-emerald-50"
        iconColor="text-emerald-600"
        accentColor="border-emerald-500"
        subtitle={isAr ? 'مؤكدة خلال الشهر' : 'Confirmed this month'}
      />}
      <StatsCard
        title={isAr ? 'ذمم مدينة مستحقة' : 'Outstanding AR'}
        value={formatCurrency(stats.arOutstanding, loc2)}
        icon={Wallet}
        iconBg="bg-red-50"
        iconColor="text-red-500"
        accentColor="border-red-400"
        subtitle={isAr ? 'غير محصَّل بعد' : 'Not yet collected'}
      />
    </div>
  );
}
