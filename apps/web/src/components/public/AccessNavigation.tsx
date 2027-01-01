'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
export function AccessNavigation({locale}:{locale:string}) {
 const pathname=usePathname()||`/${locale}/login`,isAr=locale==='ar';
 const alternate=pathname.replace(/^\/(ar|en)(?=\/|$)/,isAr?'/en':'/ar');
 return <nav aria-label={isAr?'روابط الوصول':'Access navigation'} className="mb-5 flex flex-wrap items-center justify-between gap-3 text-sm text-content-secondary">
  <Link prefetch={false} href={`/${locale}`} className="inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-brand-500">{isAr?'تعرّف على مسارات':'About Masarat'}</Link>
  <Link prefetch={false} href={alternate} hrefLang={isAr?'en':'ar'} lang={isAr?'en':'ar'} className="inline-flex min-h-11 items-center rounded px-2 font-semibold focus-visible:ring-2 focus-visible:ring-brand-500">{isAr?'English':'العربية'}</Link>
 </nav>;
}
