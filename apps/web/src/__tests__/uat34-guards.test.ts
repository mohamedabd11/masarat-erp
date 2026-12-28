import { describe,expect,it } from 'vitest';
import {amountInArabicWords}from '@/lib/sar-words';
import {validateSupplierFields}from '@/lib/profile-validation';
describe('reported document wording and supplier validation',()=>{
 it.each([[100,'ريال سعودي واحد'],[200,'ريالان سعوديان'],[300,'ثلاثة ريالات سعودية'],[400,'أربعة ريالات سعودية'],[500,'خمسة ريالات سعودية'],[1000,'عشرة ريالات سعودية'],[1100,'أحد عشر ريالًا سعوديًا'],[10000,'مائة ريال سعودي'],[1,'هللة واحدة'],[2,'هللتان'],[3,'ثلاث هللات'],[104,'ريال سعودي واحد وأربع هللات']])('formats %s halalas for a customer voucher',(n,text)=>expect(amountInArabicWords(Number(n))).toBe(`فقط ${text} لا غير`));
 it.each([['phone','abc'],['email','bad-email'],['vatNumber','123']])('returns a field-specific error for %s',(key,value)=>expect(validateSupplierFields({[key]:value})).toBeTruthy());
});
