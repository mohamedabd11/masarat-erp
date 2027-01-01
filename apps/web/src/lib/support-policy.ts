/** Current preview policy. Production channels require a separately approved change. */
export const MASARAT_SUPPORT_POLICY = {
 stage: 'preview',
 contact: null,
 title: { ar: 'متابعة اختبارات مسارات', en: 'Masarat preview test support' },
 instruction: { ar: 'أرسل تقرير UAT عبر قناة التواصل نفسها مع منسق الاختبار الذي زودك برابط المعاينة.', en: 'Send your UAT report through the same communication channel as the test coordinator who supplied your preview link.' },
 notice: { ar: 'هذه قناة متابعة للمعاينة التجريبية. لم تعتمد أو تنشر قنوات دعم الإنتاج أو أوقات الاستجابة بعد.', en: 'This is follow-up for the testing preview. Production support channels and response times have not yet been approved and published.' },
 subscriptionAction: { ar: 'متابعة الاشتراك التجريبي', en: 'Preview subscription help' },
 subscriptionNotice: { ar: 'لمتابعة حالة الاشتراك في المعاينة، راجع منسق الاختبار عبر معلومات الدعم.', en: 'For preview subscription follow-up, contact your test coordinator using the support information.' },
} as const;
export function supportPageHref(locale:string) { return `/${locale==='ar'?'ar':'en'}/support`; }
