import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { customers, journalEntries, journalLines, chartOfAccounts, auditLog } from './schema';
import { BusinessError, assertRole, authCanAccessFeature, ROLES_ACCOUNTANT_UP, type AuthClaims } from './api-auth';
import { assertPeriodOpen } from './period-lock';
import { getNextJournalNumber } from './invoice-counter';
import { isStrictIsoDate, todayIsoDate } from './report-dates';

export function assertOpeningAccess(auth: AuthClaims) {
  assertRole(auth.role,[...ROLES_ACCOUNTANT_UP]);
  if (!authCanAccessFeature(auth,'accounting')) throw new BusinessError('لا تملك صلاحية ترحيل الأرصدة الافتتاحية',403);
}
export interface OpeningInput { amountHalalas?:number; date?:string; offsetAccountId?:string; reference?:string; approveLegacyOpening?:boolean; expectedUpdatedAt?:string }
function validateDocument(input:OpeningInput) {
  if (typeof input.date!=='string'||!isStrictIsoDate(input.date)||input.date>todayIsoDate()) throw new BusinessError('اختر تاريخ افتتاحي صحيحًا لا يتجاوز اليوم',400);
  if (typeof input.reference!=='string'||!input.reference.trim()||input.reference.trim().length>200) throw new BusinessError('مرجع اعتماد الرصيد الافتتاحي مطلوب وبحد أقصى 200 حرف',400);
}
/** Dated, posted openings and reversals come from GL; undated legacy fields stay disclosed, never backfilled. */
export function openingBalanceAsOf(agencyId:string,asOf:string) {
 return sql<string>`case when exists(select 1 from journal_entries co where co.agency_id=${agencyId} and co.source='customer_opening' and co.source_id=${customers.id}) then
 coalesce((select sum(cl.debit_halalas-cl.credit_halalas) from journal_entries ce join journal_lines cl on cl.entry_id=ce.id and cl.agency_id=${agencyId} and cl.account_code='1120'
 where ce.agency_id=${agencyId} and ce.is_posted=true and ce.date<=${asOf} and ((ce.source='customer_opening' and ce.source_id=${customers.id}) or (ce.source='customer_opening_reversal' and ce.source_id in(select co.id from journal_entries co where co.agency_id=${agencyId} and co.source='customer_opening' and co.source_id=${customers.id})))),0)
 else ${customers.openingBalanceHalalas} end`;
}
export async function readOpeningHistory(tx:Tx,agencyId:string,customerId:string) {
 const originals=tx.select({id:journalEntries.id}).from(journalEntries).where(and(eq(journalEntries.agencyId,agencyId),eq(journalEntries.source,'customer_opening'),eq(journalEntries.sourceId,customerId)));
 return tx.select({id:journalEntries.id,entryNumber:journalEntries.entryNumber,date:journalEntries.date,reference:journalEntries.reference,source:journalEntries.source,sourceId:journalEntries.sourceId,
  debitHalalas:journalLines.debitHalalas,creditHalalas:journalLines.creditHalalas}).from(journalEntries)
  .innerJoin(journalLines,and(eq(journalLines.entryId,journalEntries.id),eq(journalLines.agencyId,agencyId),eq(journalLines.accountCode,'1120')))
  .where(and(eq(journalEntries.agencyId,agencyId),eq(journalEntries.isPosted,true),or(and(eq(journalEntries.source,'customer_opening'),eq(journalEntries.sourceId,customerId)),and(eq(journalEntries.source,'customer_opening_reversal'),inArray(journalEntries.sourceId,originals)))))
  .orderBy(journalEntries.date,journalEntries.createdAt,journalEntries.id);
}
export async function postCustomerOpening(tx:Tx,auth:AuthClaims,customerId:string,input:OpeningInput,action:'post'|'reverse'='post') {
 assertOpeningAccess(auth);validateDocument(input);
 const {agencyId,uid}=auth,date=input.date!,reference=input.reference!.trim();
 const [customer]=await tx.select().from(customers).where(and(eq(customers.id,customerId),eq(customers.agencyId,agencyId))).for('update');
 if(!customer)throw new BusinessError('العميل غير موجود',404);
 if(typeof input.expectedUpdatedAt!=='string'||!Number.isFinite(Date.parse(input.expectedUpdatedAt))||Date.parse(input.expectedUpdatedAt)!==customer.updatedAt.getTime())throw new BusinessError('تغيرت بيانات العميل. أعد تحميل مستند الافتتاحي قبل الترحيل.',409);
 const history=await readOpeningHistory(tx,agencyId,customerId);
 if(history.some(e=>e.date>date))throw new BusinessError('التاريخ يسبق حركة افتتاحية لاحقة؛ راجع تسلسل المستندات',409);
 await assertPeriodOpen(agencyId,date,tx);
 const id=crypto.randomUUID(),entryNumber=await getNextJournalNumber(agencyId,Number(date.slice(0,4)),tx);
 let amount:number,sourceId=customerId,source='customer_opening';
 let lines:{accountCode:string;accountNameAr:string|null;accountNameEn:string|null;debitHalalas:number;creditHalalas:number}[];
 if(action==='post'){
  amount=input.amountHalalas!;
  if(!Number.isSafeInteger(amount)||amount<=0)throw new BusinessError('الرصيد الافتتاحي يجب أن يكون مبلغًا صحيحًا موجبًا بالهللة',400);
  const active=history.reduce((s,e)=>s+e.debitHalalas-e.creditHalalas,0);
  if(active!==0)throw new BusinessError('يوجد رصيد افتتاحي مرحّل؛ اعكس مستنده أولًا قبل إدخال بديل',409);
  if(customer.openingBalanceHalalas!==0&&(history.length||input.approveLegacyOpening!==true||customer.openingBalanceHalalas!==amount))throw new BusinessError('الرصيد السابق غير مرحّل. يتطلب اعتمادًا صريحًا بنفس المبلغ وتاريخه وحسابه المقابل؛ لا تعديل تلقائي.',409);
  if(!customer.isActive)throw new BusinessError('فعّل سجل العميل قبل ترحيل رصيد جديد',422);
  const [offset]=await tx.select().from(chartOfAccounts).where(and(eq(chartOfAccounts.id,input.offsetAccountId??''),eq(chartOfAccounts.agencyId,agencyId),eq(chartOfAccounts.type,'equity'),eq(chartOfAccounts.isActive,true),eq(chartOfAccounts.allowDirectEntry,true))).for('share');
  const [receivable]=await tx.select().from(chartOfAccounts).where(and(eq(chartOfAccounts.agencyId,agencyId),eq(chartOfAccounts.code,'1120'),eq(chartOfAccounts.isActive,true),eq(chartOfAccounts.allowDirectEntry,true))).for('share');
  if(!offset||!receivable)throw new BusinessError('اختر حساب حقوق ملكية نشطًا يقبل القيد المباشر، وتحقق من تهيئة 1120. لا يُختار حساب مقابل تلقائيًا.',422);
  lines=[{accountCode:receivable.code,accountNameAr:receivable.nameAr,accountNameEn:receivable.nameEn,debitHalalas:amount,creditHalalas:0},{accountCode:offset.code,accountNameAr:offset.nameAr,accountNameEn:offset.nameEn,debitHalalas:0,creditHalalas:amount}];
 }else{
  const reversed=new Set(history.filter(e=>e.source==='customer_opening_reversal').map(e=>e.sourceId));
  const original=history.find(e=>e.source==='customer_opening'&&!reversed.has(e.id));
  if(!original||original.debitHalalas<=0||customer.openingBalanceHalalas!==original.debitHalalas)throw new BusinessError('لا يوجد رصيد افتتاحي مرحّل قابل للعكس أو يحتاج السجل إلى مطابقة',409);
  amount=original.debitHalalas;source='customer_opening_reversal';sourceId=original.id;
  const originalLines=await tx.select().from(journalLines).where(and(eq(journalLines.entryId,original.id),eq(journalLines.agencyId,agencyId)));
  lines=originalLines.map(l=>({accountCode:l.accountCode,accountNameAr:l.accountNameAr,accountNameEn:l.accountNameEn,debitHalalas:l.creditHalalas,creditHalalas:l.debitHalalas}));
 }
 await tx.insert(journalEntries).values({id,agencyId,entryNumber,date,reference,source,sourceId,isPosted:true,totalDebitHalalas:amount,totalCreditHalalas:amount,createdBy:uid,
  descriptionAr:`${action==='post'?'رصيد افتتاحي عميل':'عكس رصيد افتتاحي عميل'} — ${customer.nameAr}`,descriptionEn:action==='post'?'Customer opening balance':'Customer opening balance reversal'});
 await tx.insert(journalLines).values(lines.map((l,i)=>({...l,id:crypto.randomUUID(),agencyId,entryId:id,sortOrder:i+1})));
 await tx.update(customers).set({openingBalanceHalalas:action==='post'?amount:0,updatedAt:new Date(Math.max(Date.now(),customer.updatedAt.getTime()+1))}).where(and(eq(customers.id,customerId),eq(customers.agencyId,agencyId)));
 await tx.insert(auditLog).values({id:crypto.randomUUID(),agencyId,userId:uid,action:action==='post'?'create':'reverse',resource:'customer_opening',resourceId:customerId,
  after:{entryNumber,date,reference,amountHalalas:amount,sourceId,legacyApproval:customer.openingBalanceHalalas>0&&history.length===0&&input.approveLegacyOpening===true}});
 return {entryId:id,entryNumber,date,amountHalalas:amount};
}
