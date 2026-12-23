import { isIsoDate } from './hr-validation';

/** Remittance billing is positive; credit adjustments use the existing ACM flow. */
export function validateBspBilling(body:Record<string,unknown>):string|null {
  if(typeof body.billingPeriod!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(body.billingPeriod)||!isIsoDate(body.billingPeriod+'-01')||!isIsoDate(body.dueDate))return 'الفترة أو تاريخ الاستحقاق غير صالح';
  const sales=body.totalSalesHalalas,refunds=body.totalRefundsHalalas??0,commission=body.totalCommissionHalalas??0,net=body.netRemitHalalas;
  if(![sales,refunds,commission].every(n=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0)||typeof net!=='number'||!Number.isSafeInteger(net)||net<=0)return 'أدخل مبالغ صحيحة غير سالبة وصافي استحقاق موجب';
  const expected=Number(sales)-Number(refunds)-Number(commission);
  if(!Number.isSafeInteger(expected)||expected!==net)return 'صافي BSP يجب أن يساوي المبيعات ناقص الاسترجاعات والعمولات؛ لم يُحفظ أي قيد';
  return null;
}
