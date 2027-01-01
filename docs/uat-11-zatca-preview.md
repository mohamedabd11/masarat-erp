# متابعة مسارات ERP بعد UAT-11

هذا السجل يربط مصدر المعاينة الذي اختُبر على Vercel بنتائج BUG-38 وتعليمات متابعة الاختبار من أي محادثة.

| البند | القيمة |
| --- | --- |
| المستودع | `mohamedabd11/masarat-erp` |
| فرع المتابعة | `codex/uat11-zatca-verified` |
| معرّف بناء المعاينة | `zatca-dev-verified-20261221090350` |
| مشروع Vercel | `masarat-projects/masarat-erp-preview-1339` |
| معرّف المشروع | `prj_bo2oCPYyCVU3TrXe7CB1SZtMBJrW` |
| معرّف الفريق | `team_c4TrdGnWLAqAGuT9scWsdfUQ` |
| معرّف النشر | `dpl_GQV2nZ834hcyTcoZ4k4a8VVw1qn8` |

- [نسخة المعاينة، تبويب الفوترة الإلكترونية](https://masarat-erp-preview-1339.vercel.app/ar/settings?tab=zatca)
- [لوحة مشروع Vercel](https://vercel.com/masarat-projects/masarat-erp-preview-1339)
- [صفحة النشر الذي اختُبر](https://vercel.com/masarat-projects/masarat-erp-preview-1339/GQV2nZ834hcyTcoZ4k4a8VVw1qn8)
- [العنوان الخاص بالنشر](https://masarat-erp-preview-1339-pqn09q5iy-masarat-projects.vercel.app)

## نتيجة BUG-38

تأكد في بوابة المطورين أن بيانات اتصال الاختبار النهائية تُعاد مع شهادة تحمل مفتاحًا عامًا مختلفًا عن مفتاح طلب التأهيل. في بيئة المطورين وحدها، يستخدم التطبيق بيانات الاتصال النهائية لطلبات API التجريبية ويوقّع الفواتير بشهادة الامتثال المطابقة لمفتاح الجهاز. يتطلب التأهيل في المحاكاة والإنتاج تطابق مفتاح الشهادة النهائية. استُخدم تنسيق عينة SDK في توقيع B2C.

| الفحص الحي | مستند الاختبار | النتيجة |
| --- | --- | --- |
| تأهيل المطورين | سجل تأهيل الوكالة | اكتمل وسجل الرمز `DEVELOPER_SAMPLE_CSID` |
| فاتورة قياسية B2B | `DEV-000009` | `CLEARED` |
| فاتورة مبسطة B2C | `DEV-000010` | `REPORTED` مع تحذير `certificate-issuer-name` |
| إشعار دائن | `DEV-000011` | `CLEARED` |
| عنوان غير صالح | `DEV-000012` | رُفض برمز `XSD_ZATCA_INVALID` وعُرضت تحذيرات العنوان |

تأكد الفحص من حفظ النتائج ومعرّفات UUID، ورفض وصول وكالة خارج قائمة السماح، وثبات حالة المحاكاة. أُجري التحقق الحي عبر API التطبيق. إعادة الاختبار من شاشة المستخدم ما زالت خطوة قبول منفصلة، إذ تعذّر الفحص المرئي على متصفح بيئة العمل بسبب شهادة وسيط الشبكة.

## مسارات العمل

- طلب شهادة الامتثال في [onboard/route.ts](../apps/web/src/app/api/agencies/zatca/onboard/route.ts).
- إكمال التأهيل في [complete-onboarding/route.ts](../apps/web/src/app/api/agencies/zatca/complete-onboarding/route.ts).
- قراءة الشهادات وفحص المفتاح في [zatca-profile.ts](../apps/web/src/lib/zatca-profile.ts).
- اتصال بوابة الهيئة في [api-client.ts](../packages/zatca/src/api-client.ts)، والتوقيع في [signing.ts](../packages/zatca/src/signing.ts).
- حفظ مستندات الاختبار ونتائجها في [developer-documents/route.ts](../apps/web/src/app/api/agencies/zatca/developer-documents/route.ts).

## إعادة تشغيل الاختبارات

نجحت 86 حالة على Node.js 24 وPostgreSQL محلي، بما فيها اختبارات المحاسبة والمخطط وعزل المطورين. استخدم Node.js 20 أو أحدث وpnpm 9 وOpenSSL. اضبط `TEST_DATABASE_URL` على قاعدة PostgreSQL اختبار محلية جديدة ومخصصة لهذه المجموعة، ثم شغّل من جذر المستودع:

```bash
pnpm install --frozen-lockfile
: "${TEST_DATABASE_URL:?Set TEST_DATABASE_URL to an isolated test database}"
export DATABASE_URL="$TEST_DATABASE_URL"
pnpm --dir apps/web run db:migrate
pnpm --dir apps/web exec vitest run --testTimeout 30000 \
  src/__tests__/zatca-developer.test.ts \
  src/__tests__/zatca-signing.test.ts \
  src/__tests__/zatca-einvoice.test.ts \
  src/__tests__/integration/zatca-developer.integration.test.ts \
  src/__tests__/integration/financial-cycle.integration.test.ts \
  src/__tests__/migration-chain.test.ts
```

تُحفظ إعدادات التشغيل والأسرار في Vercel. لنسخة معاينة جديدة يُمرر `MASARAT_ZATCA_DEVELOPER_AGENCIES` بمعرّف وكالة الاختبار المصرّح لها في البيئة هناك. كان نشر المعاينة عبر Vercel CLI، وصفحة النشر أعلاه تشير إلى النسخة نفسها حتى بعد تحديث رابط المعاينة المعتاد.

## مرجع المصدر

يطابق commit المصدر `27175b1ada409466a1198612e4fb8e55cf5521df` ملفات النشر الـ858، باستثناء ملف ربط Vercel CLI المحلي المستبعد من GitHub. أُضيف دليل المتابعة في commit لاحق. [افتح لقطة المصدر](https://github.com/mohamedabd11/masarat-erp/tree/27175b1ada409466a1198612e4fb8e55cf5521df)

## متابعة UAT-12

أبلغ اختبار الواجهة التالي عن اختفاء بطاقة المطورين. يوجد إصلاح ظهور البطاقة وتشخيص المنع في فرع `codex/uat12-zatca-visibility`؛ راجع [دليل UAT-12](uat-12-zatca-visibility.md) قبل اعتماد القبول أو نشر تعديل جديد.
