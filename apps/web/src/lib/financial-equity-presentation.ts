import type { FinancialStatementPeriod } from './financial-statement-draft';
import { EQUITY_MOVEMENTS } from './financial-review-model';
/** Preserve signed movements per component: a reserve transfer can net to zero in total. */
export function financialEquityComparisons(current:FinancialStatementPeriod|null|undefined,comparison:FinancialStatementPeriod|null|undefined,isAr:boolean){
 const t=(a:string,e:string)=>isAr?a:e;
 const names={owner_contribution:t('صافي مساهمات الملاك','Net owner contributions'),distribution:t('توزيعات ومسحوبات — مبالغ موقعة','Distributions/drawings — signed amounts'),reserve_transfer:t('صافي تحويلات الاحتياطيات — التفصيل بالمكونات','Net reserve transfers — component detail'),other_equity:t('صافي حركات الملكية الأخرى','Net other equity movements'),oci:t('الدخل الشامل الآخر المثبت','Recorded OCI'),pendingClassification:t('حركة غير مصنفة — قد تتصافى إلى صفر','Unclassified movement — may net to zero')};
 const kinds=[...EQUITY_MOVEMENTS.filter(kind=>kind!=='oci'||current?.otherComprehensiveIncome!=null||comparison?.otherComprehensiveIncome!=null),'pendingClassification' as const];
 return kinds.flatMap(kind=>{
  const a=new Map((current?.equity.rows??[]).map(row=>[row.code,row])),b=new Map((comparison?.equity.rows??[]).map(row=>[row.code,row]));
  const details=[...new Set([...a.keys(),...b.keys()])].flatMap(code=>{const now=a.get(code)?.[kind]??0,prior=b.get(code)?.[kind]??0;if(!now&&!prior)return [];const row=a.get(code)??b.get(code)!;return [{key:kind+'/'+code,label:code+' · '+(isAr?row.nameAr:row.nameEn||row.nameAr),current:current?now:null,comparative:comparison?prior:null,emphasis:false}]});
  return [{key:kind,label:names[kind],current:current?current.equity.totals[kind]??0:null,comparative:comparison?comparison.equity.totals[kind]??0:null,emphasis:true},...details];
 });
}
