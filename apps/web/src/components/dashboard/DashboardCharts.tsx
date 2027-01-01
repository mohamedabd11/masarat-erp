'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@masarat/firebase';
import { bookingServiceName } from '@/lib/booking-voucher';
import { apiFetch } from '@/lib/api-client';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer,
} from 'recharts';
import { Card, CardHeader, CardTitle } from '@/components/ui/Card';
import { formatCurrency } from '@/lib/utils';
import { useTheme } from '@/providers/ThemeProvider';

// ─── Helpers ──────────────────────────────────────────────────────────────────

const MONTHS_AR = ['يناير','فبراير','مارس','أبريل','مايو','يونيو','يوليو','أغسطس','سبتمبر','أكتوبر','نوفمبر','ديسمبر'];
const MONTHS_EN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

const TYPE_COLORS: Record<string, string> = {
  flight:       '#3b82f6',
  hotel:        '#8b5cf6',
  umrah:        '#f59e0b',
  hajj:         '#d97706',
  visa:         '#ef4444',
  family_visit: '#ec4899',
  package:      '#10b981',
  insurance:    '#06b6d4',
  transfer:     '#84cc16',
  cruise:       '#6366f1',
  flight_hotel: '#0ea5e9',
};
interface MonthPoint { month: string; revenue: number; }
interface TypePoint  { name: string; value: number; color: string; }

// ─── Custom Tooltip ───────────────────────────────────────────────────────────

function RevenueTooltip({ active, payload, label, isAr }: {
  active?: boolean; payload?: Array<{ value: number }>; label?: string; isAr: boolean;
}) {
  if (!active || !payload?.length) return null;
  const loc = isAr ? 'ar-SA' : 'en-SA';
  return (
    <div className="bg-surface-elevated border border-surface-border rounded-xl shadow-lg px-4 py-2.5 text-sm">
      <p className="font-semibold text-content-primary mb-0.5">{label}</p>
      <p className="text-brand-600 font-bold">{formatCurrency((payload[0]?.value ?? 0) * 100, loc)}</p>
    </div>
  );
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function DashboardCharts({ locale, showBookingTypes }: { locale: string; showBookingTypes: boolean }) {
  const { user } = useAuth();
  const { resolved } = useTheme();
  const isDark = resolved === 'dark';
  const isAr  = locale === 'ar';
  const loc2  = isAr ? 'ar-SA' : 'en-SA';
  const months = isAr ? MONTHS_AR : MONTHS_EN;

  // Theme-aware chart palette (Recharts needs concrete values, not CSS vars).
  const axisTick     = isDark ? '#cbd5e1' : '#475569';
  const barColor     = isDark ? '#3b82f6' : '#0ea5e9';
  const cursorFill   = isDark ? 'rgba(148, 163, 184, 0.08)' : '#f1f5f9';
  const barGlow      = isDark ? 'drop-shadow(0 0 6px rgba(59, 130, 246, 0.5))' : undefined;


  const [revenue,  setRevenue]  = useState<MonthPoint[]>([]);
  const [types,    setTypes]    = useState<TypePoint[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [error, setError] = useState(false);
  const [dataScope, setDataScope] = useState('');
  const [tick, setTick] = useState(0);

  const agencyId = (user?.agencyId as string | undefined) ?? null;
  const scope = JSON.stringify([user?.uid, agencyId, isAr, showBookingTypes, tick]);

  useEffect(() => {
    if (!agencyId) return;
    let cancelled = false;
    setLoading(true);
    setError(false);

    Promise.all([
      apiFetch<{ invoices: Record<string, unknown>[] }>('/api/invoices'),
      showBookingTypes ? apiFetch<{ serviceTypes: { serviceType: string; customTypeName: string | null; count: number }[] }>('/api/bookings?view=service-distribution') : Promise.resolve({ serviceTypes: [] }),
    ])
      .then(([invData, bkData]) => {
        if (cancelled) return;

        // ── Revenue: last 6 months ───────────────────────────────────────────
        const now   = new Date();
        const revenueMap: Record<string, number> = {};
        for (let i = 5; i >= 0; i--) {
          const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
          revenueMap[`${d.getFullYear()}-${d.getMonth()}`] = 0;
        }

        for (const inv of invData.invoices) {
          const date = inv.createdAt ? new Date(inv.createdAt as string) : null;
          if (!date) continue;
          const key = `${date.getFullYear()}-${date.getMonth()}`;
          if (!(key in revenueMap)) continue;
          const grand = Number(inv.totalHalalas ?? inv.subtotalHalalas ?? 0);
          revenueMap[key] = (revenueMap[key] ?? 0) + grand;
        }

        const revenuePoints: MonthPoint[] = Object.keys(revenueMap).map(key => {
          const [y, m] = key.split('-').map(Number) as [number, number];
          return {
            month:   months[m] ?? '',
            // store in SAR (divide halalas by 100) for cleaner axis labels
            revenue: Math.round((revenueMap[key] ?? 0) / 100),
          };
        });

        // ── Booking types ────────────────────────────────────────────────────
        const typeCount = new Map<string, TypePoint>();
        for (const service of bkData.serviceTypes) {
          const name = bookingServiceName(service, isAr);
          const color = TYPE_COLORS[service.serviceType] ?? '#94a3b8';
          const value = (typeCount.get(name)?.value ?? 0) + service.count;
          typeCount.set(name, { name, value, color });
        }
        const typePoints = [...typeCount.values()].sort((a, b) => b.value - a.value);

        setRevenue(revenuePoints);
        setTypes(typePoints);
      })
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) { setDataScope(scope); setLoading(false); } });

    return () => { cancelled = true; };
  }, [agencyId, isAr, months, showBookingTypes, scope]);

  if (!agencyId || loading || dataScope !== scope) {
    return (
      <div className={`grid grid-cols-1 ${showBookingTypes ? 'xl:grid-cols-3' : 'xl:grid-cols-1'} gap-6`} role="status" aria-label={isAr ? 'جارٍ التحميل…' : 'Loading…'} aria-busy="true">
        <div className="xl:col-span-2 animate-pulse h-56 bg-slate-100 rounded-2xl" />
        <div className="animate-pulse h-56 bg-slate-100 rounded-2xl" />
      </div>
    );
  }

  if (error) return <Card><p role="alert" className="text-sm text-slate-600">{isAr ? 'تعذّر تحميل بيانات الرسوم.' : 'Unable to load chart data.'}</p><button type="button" onClick={() => setTick(n => n + 1)} className="mt-3 text-sm font-semibold text-brand-600">{isAr ? 'إعادة المحاولة' : 'Retry'}</button></Card>;

  const hasRevenue = revenue.some(r => r.revenue > 0);
  const hasTypes   = types.length > 0;

  return (
    <div className={`grid grid-cols-1 ${showBookingTypes ? 'xl:grid-cols-3' : 'xl:grid-cols-1'} gap-6`}>

      {/* ── Revenue bar chart ───────────────────────────────────────────── */}
      <Card className={showBookingTypes ? 'xl:col-span-2' : ''}>
        <CardHeader>
          <CardTitle>{isAr ? 'إجمالي الفواتير (آخر 6 أشهر)' : 'Invoice totals — Last 6 Months'}</CardTitle>
        </CardHeader>

        {hasRevenue ? (
          <div className="h-52 -mx-1">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={revenue} barSize={28} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <XAxis
                  dataKey="month"
                  tick={{ fontSize: 11, fill: axisTick, fontFamily: 'inherit' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: axisTick, fontFamily: 'inherit' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={v => v >= 1000 ? `${(v / 1000).toFixed(0)}k` : String(v)}
                  width={36}
                />
                <Tooltip
                  content={<RevenueTooltip isAr={isAr} />}
                  cursor={{ fill: cursorFill, radius: 6 }}
                />
                <Bar dataKey="revenue" fill={barColor} radius={[6, 6, 0, 0]} style={{ filter: barGlow }} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="h-52 flex items-center justify-center text-sm text-slate-400">
            {isAr ? 'لا توجد فواتير بعد' : 'No invoices yet'}
          </div>
        )}
        <p className="text-[11px] text-slate-400 mt-2">
          {isAr ? '* إجمالي فواتير العملاء بالريال السعودي شامل الضريبة' : '* Gross customer invoices, SAR incl. VAT'}
        </p>
      </Card>

      {/* ── Booking type donut ──────────────────────────────────────────── */}
      {showBookingTypes && <Card>
        <CardHeader>
          <CardTitle>{isAr ? 'توزيع الحجوزات' : 'Bookings by Type'}</CardTitle>
        </CardHeader>

        {hasTypes ? (
          <div className="space-y-3">
            <ul aria-label={isAr ? 'أنواع الحجوزات وأعدادها ونسبها' : 'Booking types, counts and percentages'} className="max-h-80 overflow-y-auto space-y-2 pe-1 text-xs">
              {types.map(entry => <li key={entry.name} className="space-y-1 border-b border-slate-100 pb-2"><div className="flex items-start gap-2"><span aria-hidden="true" className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{background:entry.color}} /><span className="min-w-0 flex-1 break-words">{entry.name}</span><bdi className="shrink-0 tabular-nums">{entry.value} · {(entry.value / types.reduce((sum, x) => sum + x.value, 0) * 100).toFixed(1)}%</bdi></div><div aria-hidden="true" className="h-1.5 rounded bg-slate-100"><div className="h-1.5 rounded bg-brand-500" style={{width:`${entry.value / types.reduce((sum,x)=>sum+x.value,0)*100}%`}} /></div></li>)}
            </ul>
          </div>
        ) : (
          <div className="h-52 flex items-center justify-center text-sm text-slate-400">
            {isAr ? 'لا توجد حجوزات بعد' : 'No bookings yet'}
          </div>
        )}
      </Card>}

    </div>
  );
}
