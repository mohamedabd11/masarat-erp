import { AccessNavigation } from '@/components/public/AccessNavigation';
import { PublicPolicyLinks } from '@/components/public/PublicPolicyLinks';
import type { ReactNode } from 'react';
import { MasaratLogo } from '@/components/ui/MasaratLogo';

export default function AuthLayout({ children, params: { locale } }: { children: ReactNode; params: { locale: string } }) {
  const isAr = locale === 'ar';
  const isUiPreview = process.env.MASARAT_UI_PREVIEW === '1';

  return (
    <div className="min-h-screen flex">
      {/* Left panel — calm brand panel (hidden on mobile). Marketing lives on the
          public landing page; the login stays focused. */}
      <div className="hidden lg:flex lg:w-1/2 bg-gradient-to-br from-brand-800 via-brand-700 to-brand-500 flex-col items-center justify-center p-12 text-white relative overflow-hidden">
        {/* Decorative circles */}
        <div className="absolute -top-24 -start-24 w-96 h-96 bg-white/5 rounded-full" />
        <div className="absolute -bottom-16 -end-16 w-72 h-72 bg-white/5 rounded-full" />

        <div className="max-w-sm text-center relative z-10">
          <div className="mx-auto mb-6 w-fit">
            <MasaratLogo size={120} variant="full" tone="inverse" alt={isAr ? 'مسارات' : 'Masarat'} />
          </div>

          <p className="text-lg text-brand-100">
            {isAr ? 'نظام إدارة وكالات السفر' : 'Travel Agency Management System'}
          </p>

          {/* Minimal trust row — not a marketing grid */}
          <div className="mt-10 flex items-center justify-center gap-5 text-sm text-brand-100/90">
            <span>{isAr ? 'محاسبة متكاملة' : 'Integrated accounting'}</span>
            <span className="w-1 h-1 rounded-full bg-white/40" />
            <span>{isAr ? 'ضريبة القيمة المضافة' : 'VAT support'}</span>
            <span className="w-1 h-1 rounded-full bg-white/40" />
            <span>{isAr ? 'العربية والإنجليزية' : 'Arabic and English'}</span>
          </div>

          <a
            href={`/${locale}`}
            className="mt-10 inline-block text-sm text-white/80 hover:text-white underline underline-offset-4 transition-colors"
          >
            {isAr ? '← تعرّف على النظام' : 'Learn about Masarat →'}
          </a>
        </div>
      </div>

      {/* Right panel — form */}
      <div className="flex-1 flex items-center justify-center p-4 sm:p-8 bg-surface-muted">
        {/* Card on mobile, frameless on desktop */}
        <div data-auth-card className="w-full max-w-md min-w-0 bg-surface-card text-content-primary rounded-2xl shadow-card p-6 sm:p-8">
          <AccessNavigation locale={locale} />
          {isUiPreview ? (
            <section aria-labelledby="preview-access-heading" className="space-y-4">
              <div className="lg:hidden">
                <MasaratLogo size={96} variant="full" alt={isAr ? 'مسارات' : 'Masarat'} />
              </div>
              <h1 id="preview-access-heading" className="text-2xl font-bold text-slate-900">
                {isAr ? 'معاينة الواجهة' : 'Interface preview'}
              </h1>
              <p className="leading-relaxed text-slate-600">
                {isAr
                  ? 'تسجيل الدخول غير متاح في هذه المعاينة إلى أن تُربط خدمات الاختبار.'
                  : 'Sign-in will be available once test services are connected to this preview.'}
              </p>
              <a href={`/${locale}`} className="inline-block font-medium text-brand-700 underline underline-offset-4">
                {isAr ? 'استعرض الصفحة الرئيسية' : 'View the home page'}
              </a>
            </section>
          ) : children}
          <div className="mt-6 border-t border-surface-border pt-3"><PublicPolicyLinks locale={locale}/></div>
        </div>
      </div>
    </div>
  );
}
