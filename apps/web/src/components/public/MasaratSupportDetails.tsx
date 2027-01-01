import Link from 'next/link';
import { MASARAT_SUPPORT_POLICY, supportPageHref } from '@/lib/support-policy';
export function MasaratSupportDetails({locale}:{locale:string}) {
 const lang=locale==='ar'?'ar':'en';
 return <section data-platform-support="preview" className="space-y-3 rounded-xl border border-surface-border bg-surface-card p-5 text-content-primary">
  <h2 className="font-bold">{MASARAT_SUPPORT_POLICY.title[lang]}</h2>
  <p className="text-sm leading-relaxed text-content-secondary">{MASARAT_SUPPORT_POLICY.instruction[lang]}</p>
  <p className="text-sm leading-relaxed text-content-secondary">{MASARAT_SUPPORT_POLICY.notice[lang]}</p>
  <Link prefetch={false} href={supportPageHref(locale)} className="inline-flex min-h-11 items-center rounded underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-brand-500">{lang==='ar'?'إعداد تقرير اختبار ومعلومات المتابعة':'Test reporting and follow-up information'}</Link>
 </section>;
}
