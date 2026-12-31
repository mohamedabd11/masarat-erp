import Link from 'next/link';
export function PublicPolicyLinks({locale}:{locale:string}) {
 const ar=locale==='ar';
 return <nav aria-label={ar?'معلومات الخدمة':'Service information'} className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm text-content-secondary">
  {[['terms',ar?'شروط استخدام المعاينة':'Preview terms'],['privacy',ar?'الخصوصية':'Privacy'],['support',ar?'الدعم':'Support']].map(([path,label])=><Link key={path} prefetch={false} href={`/${locale}/${path}`} className="inline-flex min-h-11 items-center underline underline-offset-4 rounded focus-visible:ring-2 focus-visible:ring-brand-500">{label}</Link>)}
 </nav>;
}
