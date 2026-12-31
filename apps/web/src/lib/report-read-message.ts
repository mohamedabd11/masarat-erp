import { readAccessMessage } from './read-access-message';
const messages={VAT_NOT_REGISTERED:{ar:'الوكالة غير مسجلة في ضريبة القيمة المضافة',en:'This agency is not registered for VAT.'}};
/** User-facing report errors: preserve access denials, never expose arbitrary server text. */
export function reportReadMessage(error:unknown,isAr:boolean) {
 const detail=error&&typeof error==='object'?error as {code?:string;status?:number}:{};
 if(detail.code==='VAT_NOT_REGISTERED')return messages.VAT_NOT_REGISTERED[isAr?'ar':'en'];
 return readAccessMessage(detail.status||0,isAr)||(isAr?'تعذّر تحميل التقرير. حاول مجددًا.':'Unable to load the report. Please try again.');
}
