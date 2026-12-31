'use client';

import { PublicPolicyLinks } from '@/components/public/PublicPolicyLinks';
import { TRIAL_DAYS } from '@masarat/accounting';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useAuth } from '@masarat/firebase';
import { MasaratLogo } from '@/components/ui/MasaratLogo';
import {
  Calculator, ReceiptText, Plane, Coins, Users, Landmark,
  ArrowLeft, CheckCircle2, ShieldCheck,
} from 'lucide-react';

export default function LandingPage() {
  const locale = useLocale();
  const router = useRouter();
  const { user, loading } = useAuth();

  // Logged-in users skip the marketing page and go straight to their dashboard
  // (preserves the behaviour of the old /[locale] redirect page that this replaced).
  useEffect(() => {
    if (!loading && user) router.replace(`/${locale}/dashboard`);
  }, [loading, user, locale, router]);

  const isAr   = locale === 'ar';
  const other  = isAr ? 'en' : 'ar';
  const L = (ar: string, en: string) => (isAr ? ar : en);

  // ── Features that ACTUALLY exist in the system today ──────────────────────────
  const features = [
    {
      icon: Calculator,
      title: L('إدارة محاسبية متكاملة', 'Integrated accounting tools'),
      desc:  L('قيد مزدوج ودليل حسابات وقوائم مالية وتقارير مساندة لأعمال الوكالة.',
               'Double-entry accounting, a chart of accounts, financial statements and supporting reports.'),
    },
    {
      icon: ReceiptText,
      title: L('الضريبة والفوترة الإلكترونية', 'VAT & e-invoicing'),
      desc:  L('الفواتير الضريبية ومسودة إقرار ضريبة القيمة المضافة حسب إعدادات تسجيل الوكالة، مع دعم رمز QR في الفاتورة الضريبية.',
               'Tax invoices and a draft VAT return based on agency registration settings, with QR support on tax invoices.'),
    },
    {
      icon: Plane,
      title: L('عمليات السفر', 'Travel operations'),
      desc:  L('حجوزات، عروض أسعار، وتذاكر (إصدار، إلغاء، استرداد، استبدال) مع ربط سجلات PNR.',
               'Bookings, quotes, and tickets (issue, void, refund, exchange) with PNR linkage.'),
    },
    {
      icon: Coins,
      title: L('تعدد العملات', 'Multi-currency'),
      desc:  L('حسابات وأرصدة بعملات أجنبية مع أسعار صرف وإعادة تقييم محاسبي للفروق.',
               'Foreign-currency accounts and balances with exchange rates and accounting revaluation.'),
    },
    {
      icon: Users,
      title: L('أدوار وصلاحيات', 'Roles & permissions'),
      desc:  L('فرق متعددة بصلاحيات دقيقة: مالك، مدير، محاسب، موظف — وواجهة ثنائية اللغة (عربي/إنجليزي).',
               'Multiple teams with granular roles: owner, manager, accountant, staff — and a bilingual UI (Arabic/English).'),
    },
    {
      icon: Landmark,
      title: L('الخزينة والموارد البشرية', 'Treasury & HR'),
      desc:  L('بنوك وشيكات وخزينة، ورواتب مع التأمينات الاجتماعية ومكافأة نهاية الخدمة والإجازات والحضور.',
               'Banks, cheques and treasury, plus payroll with GOSI, end-of-service, leave and attendance.'),
    },
  ];

  const btnPrimary = 'inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-6 py-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 transition-colors';
  const btnGhost   = 'inline-flex items-center justify-center gap-2 rounded-xl border border-surface-border bg-surface-card px-6 py-3 text-sm font-semibold text-content-primary hover:bg-surface-elevated transition-colors';

  return (
    <div className="min-h-screen bg-surface-muted text-content-primary">
      {/* ── Nav ─────────────────────────────────────────────────────────────── */}
      <header className="border-b border-surface-border bg-surface-card">
        <nav aria-label={L('التنقل العام','Public navigation')} data-public-nav className="mx-auto grid max-w-6xl grid-cols-[1fr_auto_auto] items-center gap-2 px-4 py-3 sm:flex sm:gap-4 sm:px-6">
          <a href={`/${locale}`} className="me-auto w-fit rounded focus-visible:ring-2 focus-visible:ring-brand-500"><MasaratLogo size={72} variant="full" alt={L('مسارات','Masarat')}/></a>
          <a href={`/${other}`} hrefLang={other} lang={other} className="inline-flex min-h-11 items-center justify-center rounded px-2 text-sm font-semibold text-content-secondary focus-visible:ring-2 focus-visible:ring-brand-500">{L('English','العربية')}</a>
          <a href={`/${locale}/login`} className="inline-flex min-h-11 items-center justify-center rounded px-2 text-sm font-medium text-content-primary focus-visible:ring-2 focus-visible:ring-brand-500">{L('تسجيل الدخول','Sign in')}</a>
          <a href={`/${locale}/register`} className={btnPrimary+' col-span-3 min-h-11 sm:col-auto sm:w-auto'}>{L('ابدأ تجربتك المجانية','Start your free trial')}</a>
        </nav>
      </header>

      {/* ── Hero ────────────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden">
        <div className="mx-auto max-w-6xl px-4 py-16 text-center sm:px-6 sm:py-24">
          <span className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-4 py-1.5 text-xs font-medium text-brand-700">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            {L(`تجربة مجانية لمدة ${TRIAL_DAYS} يومًا — دون بطاقة ائتمان`, `${TRIAL_DAYS}-day free trial — no credit card`)}
          </span>

          <h1 className="mx-auto mt-6 max-w-3xl text-4xl font-bold leading-tight text-slate-900 sm:text-5xl">
            {L('نظام إدارة وكالات السفر المتكامل', 'The integrated travel-agency management system')}
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-slate-600">
            {L('أدِر الحجوزات والتذاكر والفواتير والمحاسبة والموارد البشرية لوكالتك من منصة واحدة، مع القيد المزدوج ودليل الحسابات والقوائم والتقارير المتاحة.',
               'Run your agency’s bookings, tickets, invoices, accounting and HR from one platform, with double-entry accounting, a chart of accounts and the available statements and reports.')}
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a href={`/${locale}/register`} className={btnPrimary}>
              {L('ابدأ تجربتك المجانية', 'Start your free trial')}
              <ArrowLeft size={16} className={isAr ? '' : 'rotate-180'} />
            </a>
            <a href={`/${locale}/login`} className={btnGhost}>
              {L('تسجيل الدخول', 'Sign in')}
            </a>
          </div>
        </div>
      </section>

      {/* ── Features (what exists today) ────────────────────────────────────── */}
      <section className="mx-auto max-w-6xl px-4 pb-8 sm:px-6">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => {
            const Icon = f.icon;
            return (
              <div key={f.title} className="rounded-2xl border border-surface-border bg-surface-card p-6 shadow-sm transition-shadow hover:shadow-md">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                  <Icon size={22} />
                </div>
                <h3 className="text-base font-semibold text-slate-900">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{f.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── Trust strip ─────────────────────────────────────────────────────── */}
      <section className="mt-12 border-y border-surface-border bg-surface-card">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-8 gap-y-3 px-4 py-6 text-sm text-slate-600 sm:px-6">
          <span className="inline-flex items-center gap-2"><CheckCircle2 size={16} className="text-emerald-500" />{L('قيد مزدوج ودليل حسابات', 'Double-entry accounting and chart of accounts')}</span>
          <span className="inline-flex items-center gap-2"><ShieldCheck size={16} className="text-brand-600" />{L('ضريبة القيمة المضافة حسب إعدادات التسجيل', 'VAT based on registration settings')}</span>
          <span className="inline-flex items-center gap-2"><CheckCircle2 size={16} className="text-emerald-500" />{L('رمز QR للفاتورة الضريبية', 'Tax-invoice QR code')}</span>
          <span className="inline-flex items-center gap-2"><CheckCircle2 size={16} className="text-emerald-500" />{L('العربية والإنجليزية', 'Arabic and English')}</span>
        </div>
      </section>

      {/* ── Footer ──────────────────────────────────────────────────────────── */}
      <footer className="mx-auto max-w-6xl px-4 py-10 text-center sm:px-6">
        <div className="flex justify-center"><MasaratLogo size={36} variant="full" alt={L('مسارات — نظام إدارة وكالات السفر', 'Masarat — Travel Agency ERP')} /></div>
        <div className="mt-4"><PublicPolicyLinks locale={locale}/></div>
        <p className="mt-4 text-xs text-content-secondary">
          {L('نظام مسارات © 2026 — جميع الحقوق محفوظة', 'Masarat ERP © 2026 — All rights reserved')}
        </p>
      </footer>
    </div>
  );
}
