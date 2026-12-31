import { TRIAL_DAYS } from '@masarat/accounting';
import { MasaratLogo } from '@/components/ui/MasaratLogo';
import { AccessNavigation } from './AccessNavigation';
import { PublicPolicyLinks } from './PublicPolicyLinks';

type InformationKind='terms'|'privacy'|'support';
export function PreviewInformationPage({locale,kind}:{locale:string;kind:InformationKind}) {
 const ar=locale==='ar',L=(a:string,e:string)=>ar?a:e;
 const sections:Record<InformationKind,{title:string;items:[string,string][]}>={
  terms:{title:L('معلومات استخدام المعاينة','Preview usage information'),items:[
   [L('نطاق الاختبار','Testing scope'),L('هذه معاينة لاختبار مسارات. استخدم بيانات وهمية، ولا تدخل بيانات عملاء حقيقية أو مستندات هوية أو بيانات دفع حساسة.','This is a Masarat testing preview. Use synthetic data. Do not enter real customer records, identity documents or sensitive payment data.')],
   [L('التجربة المجانية','Free trial'),L(`يهيئ مسار التسجيل الحالي تجربة افتراضية مدتها ${TRIAL_DAYS} يومًا من إنشاء الحساب، ولا يطلب النموذج بطاقة ائتمان. راجع حالة اشتراك وكالتك والمدة والحدود المعروضة داخل الحساب.`,`The current registration workflow initializes a ${TRIAL_DAYS}-day trial from account creation and does not request a payment card. Check your agency subscription status, dates and limits inside the account.`)],
   [L('حالة الخدمة','Service status'),L('قد تتغير المعاينة أثناء إصلاح العيوب، ولا يُعتمد عليها لتشغيل أعمال فعلية أو تقديم إقرارات رسمية. الاختبارات المحاسبية لا تعني اعتماد القوائم أو اكتمال متطلبات الإطلاق.','The preview may change during defect fixes. It is not approved for real business operations or official submissions. Accounting tests do not constitute financial-statement approval or launch readiness.')],
   [L('اعتماد الإنتاج','Production approval'),L('هذه معلومات خاصة بالمعاينة، وليست شروط إنتاج معتمدة. هوية مقدم الخدمة وشروط الخدمة والدعم والاحتفاظ بالبيانات وحقوق المستخدم تحتاج إلى اعتماد ونشر قبل الإطلاق. لا يمثل التسجيل إقرارًا بقبول شروط إنتاج لم تُنشر.','This page contains preview information, not approved production terms. The provider identity, service and support terms, retention rules and user rights require approval and publication before launch. Registration does not assert acceptance of unpublished production terms.')],
  ]},
  privacy:{title:L('معلومات الخصوصية للمعاينة','Preview privacy information'),items:[
   [L('البيانات في مسار الاختبار','Data in the test workflow'),L('يستخدم التسجيل بريد المسؤول واسمه واسم الوكالة وبيانات الدخول لإنشاء هوية وربطها بالوكالة. تُحفظ سجلات الاختبار والمرفقات التي يضيفها المستخدم في خدمات التطبيق المرتبطة بالمعاينة.','Registration uses an administrator email and name, agency name and sign-in credentials to create an identity linked to the agency. Test records and uploaded attachments are stored in the application services connected to this preview.')],
   [L('تقليل البيانات','Minimize data'),L('استخدم بريد اختبار تملكه وأسماء وسجلات وهمية. لا ترفع مفاتيح خدمات أو كلمات مرور أو مستندات شخصية ضمن المرفقات أو تقارير العيوب. أخفِ البيانات الحساسة من الصور.','Use a test email you control and synthetic names and records. Do not upload service keys, passwords or personal documents in attachments or bug reports. Redact sensitive details from screenshots.')],
   [L('الخدمات المرتبطة','Connected services'),L('تستخدم المعاينة Firebase للهوية، وقاعدة PostgreSQL لبيانات التطبيق، وتخزين Vercel Blob للمرفقات، واستضافة Vercel. هذا وصف تقني للخدمات الحالية، ولا يحدد وحده موقع المعالجة أو مدة الاحتفاظ أو ضمانًا قانونيًا.','The preview uses Firebase for identity, PostgreSQL for application data, Vercel Blob for attachments and Vercel hosting. This describes the current services; it does not establish processing locations, retention periods or a legal guarantee.')],
   [L('طلبات الخصوصية والسياسة النهائية','Privacy requests and final policy'),L('لطلب مراجعة بيانات اختبار أو الإبلاغ عن كشف غير مقصود، تواصل عبر جهة تنسيق اختبار المعاينة التي زودتك بالرابط. لا توجد مدة احتفاظ أو آلية حذف ذاتية معتمدة معلنة في هذه الصفحة. قبل الإنتاج يلزم نشر مسؤول المعالجة ووسيلة التواصل والحقوق ومدد الاحتفاظ والأساس النظامي.','For review of test data or a suspected disclosure, contact the preview test coordinator who supplied your access link. This page does not announce an approved retention period or a self-service deletion process. Before production, the controller, contact channel, rights, retention rules and applicable legal basis must be published.')],
  ]},
  support:{title:L('دعم اختبارات المعاينة','Preview test support'),items:[
   [L('قناة المتابعة الحالية','Current follow-up channel'),L('أرسل تقرير UAT عبر قناة التواصل نفسها مع منسق الاختبار الذي زودك برابط المعاينة. لا توجد قناة دعم إنتاج أو أوقات استجابة معتمدة معلنة بعد.','Send your UAT report through the same communication channel as the test coordinator who supplied your preview link. A production support channel and response times have not yet been approved and published.')],
   [L('معلومات تساعد على الإصلاح','Useful report details'),L('اذكر معرّف البناء والصفحة واللغة والدور وخطوات إعادة المشكلة والنتيجة المتوقعة والفعلية. أرفق صورة منقحة عند الحاجة دون كلمات مرور أو رموز جلسات أو بيانات حقيقية.','Include the build ID, page, language, role, reproduction steps and expected and actual results. Attach a redacted screenshot if useful, without passwords, session tokens or real customer data.')],
  ]},
 };
 const content=sections[kind];
 return <main className="min-h-screen bg-surface-muted px-4 py-6 text-content-primary sm:py-10"><article data-preview-information={kind} className="mx-auto max-w-3xl rounded-2xl border border-surface-border bg-surface-card p-6 sm:p-8">
  <AccessNavigation locale={locale}/><MasaratLogo size={80} variant="full" alt={L('مسارات','Masarat')}/>
  <h1 className="mt-6 text-2xl font-bold">{content.title}</h1>
  <p role="note" className="mt-3 rounded-lg bg-surface-elevated p-3 text-sm text-content-secondary">{L('للمعاينة التجريبية فقط — اعتماد وثائق الإنتاج لاحقًا.','For the testing preview only — production policies require later approval.')}</p>
  {content.items.map(([heading,body])=><section key={heading} className="mt-6"><h2 className="text-lg font-semibold">{heading}</h2><p className="mt-2 leading-relaxed text-content-secondary">{body}</p></section>)}
  <div className="mt-8 border-t border-surface-border pt-4"><PublicPolicyLinks locale={locale}/></div>
 </article></main>;
}
