import { NextResponse } from 'next/server';
import { and, eq, desc, gte, lte, ne, sql } from 'drizzle-orm';
import { requireReportAccess } from '@/lib/report-access';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { auditLog, chartOfAccounts, financialReviews, journalEntries, journalLines } from '@/lib/schema';
import { financialReviewSchema, FINANCIAL_CLASSIFICATIONS, historicalBasisSchema } from '@/lib/financial-review-model';
import { readFinancialReviewRecord } from '@/lib/financial-review-store';
import { captureHistoricalPeriod } from '@/lib/financial-statement-draft';
import { todayIsoDate, validateReportRange } from '@/lib/report-dates';
import { z } from 'zod';

function failure(error:unknown){if(error instanceof ApiAuthError||error instanceof BusinessError)return NextResponse.json({error:error.message},{status:error.status});console.error(JSON.stringify({event:'financial_review_failed',errorType:error instanceof Error?error.name:'unknown'}));return NextResponse.json({error:'تعذر إكمال مراجعة القوائم مؤقتًا'},{status:500})}
const bodySchema=z.object({period:z.object({from:z.string(),to:z.string()}).strict(),expectedRevision:z.number().int().min(0).max(2147483646),reason:z.string().trim().min(3).max(1000),review:financialReviewSchema,
 historical:z.object({ action:z.enum(['record','restate']), basis:historicalBasisSchema }).strict().optional()}).strict();
export async function PATCH(request:Request){
 try{
  const {agencyId,uid,role}=await requireReportAccess(request);
  const raw=await request.text();if(Buffer.byteLength(raw,'utf8')>1_000_000)throw new BusinessError('حجم مراجعة القوائم يتجاوز الحد',413);
  let body:unknown;try{body=JSON.parse(raw)}catch{throw new BusinessError('بيانات المراجعة ليست JSON صالحًا',400)}
  const parsed=bodySchema.safeParse(body);
  if(!parsed.success)throw new BusinessError('بيانات مراجعة القوائم أو مراجعها غير صالحة',400);
  const {period,expectedRevision,reason,review,historical}=parsed.data;
  if(historical && !['owner','admin'].includes(role))throw new BusinessError('حفظ النسخة التاريخية وإعادة عرضها لصاحب الوكالة أو المدير المخوّل',403);
  if(historical && period.to>todayIsoDate())throw new BusinessError('لا يمكن توثيق نسخة تاريخية لتاريخ قطع مستقبلي',400);
  if(!validateReportRange(period.from,period.to).valid)throw new BusinessError('فترة المراجعة غير صالحة',400);
  if(review.transition&&review.transition.firstReportingFrom!==period.from)
   throw new BusinessError('يجب ربط سجل الانتقال بالفترة الأولى المحددة للتقرير',400);
  const result=await withAgencyContext(agencyId,async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`financial-review:${agencyId}:${period.from}:${period.to}`},0))`);
   const {snapshot:before}=await readFinancialReviewRecord(tx,agencyId,period);
   if(before.revision!==expectedRevision)throw new BusinessError('تغيرت المراجعة. أعد تحميلها قبل الحفظ',409);
   if((before.historical && historical?.action!=='restate')||(!before.historical && historical?.action==='restate'))
    throw new BusinessError('تتطلب النسخة التاريخية السابقة إعادة عرض صريحة بمرجع اعتماد',409);
   const accounts=await tx.select({code:chartOfAccounts.code,type:chartOfAccounts.type}).from(chartOfAccounts).where(eq(chartOfAccounts.agencyId,agencyId));
   const types=new Map(accounts.map(a=>[a.code,a.type]));
   for(const [code,classification] of Object.entries(review.classes)){
    const allowed=FINANCIAL_CLASSIFICATIONS[types.get(code) as keyof typeof FINANCIAL_CLASSIFICATIONS] as readonly string[]|undefined;
    if(!allowed?.includes(classification))throw new BusinessError('التصنيف لا يطابق نوع حساب الوكالة',400);
   }
   const equity=await tx.select({id:journalEntries.id}).from(journalEntries).innerJoin(journalLines,and(eq(journalLines.entryId,journalEntries.id),eq(journalLines.agencyId,agencyId)))
    .innerJoin(chartOfAccounts,and(eq(chartOfAccounts.agencyId,agencyId),eq(chartOfAccounts.code,journalLines.accountCode)))
    .where(and(eq(journalEntries.agencyId,agencyId),eq(journalEntries.isPosted,true),ne(journalEntries.source,'closing'),gte(journalEntries.date,period.from),lte(journalEntries.date,period.to),eq(chartOfAccounts.type,'equity')));
   const ids=new Set(equity.map(e=>e.id));
   if(Object.keys(review.equityEntries).some(id=>!ids.has(id)))throw new BusinessError('حركة الملكية خارج الوكالة أو الفترة أو ليست مرحّلة',400);
   const updatedAt=new Date(),revision=expectedRevision+1;
   const metadata=historical?{revision,basis:historical.basis,recordedAt:updatedAt.toISOString(),recordedBy:uid,reason}:undefined;
   const historicalStatement=metadata?{metadata,...await captureHistoricalPeriod(tx,agencyId,period,review,metadata.basis)}:undefined;
   const after={revision,updatedBy:uid,updatedAt:updatedAt.toISOString(),review,...(metadata?{historical:metadata}:{})};
   const stored=historicalStatement?{...review,historicalStatement}:review;
   await tx.insert(financialReviews).values({agencyId,...period,revision,review:stored,updatedBy:uid,updatedAt}).onConflictDoUpdate({
    target:[financialReviews.agencyId,financialReviews.from,financialReviews.to],set:{revision,review:stored,updatedBy:uid,updatedAt}});
   await tx.insert(auditLog).values({id:crypto.randomUUID(),agencyId,userId:uid,action:'update',resource:'financial_statement_review',
    resourceId:period.from+'/'+period.to,before,after:historicalStatement?{...after,historicalStatement}:after,
    metadata:{reason,presentationOnly:true,...(historical?{historicalAction:historical.action,previousHistoricalRevision:before.historical?.revision??null}:{})}});
   return after;
  },historical?{isolationLevel:'repeatable read'}:undefined);
  return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
 }catch(error){
  const details=error as {code?:string;cause?:{code?:string}};
  if((details?.code??details?.cause?.code)==='40001')return failure(new BusinessError('تغيرت المراجعة. أعد تحميلها قبل الحفظ',409));
  return failure(error);
 }
}
export async function GET(request:Request){
 try{
  const {agencyId}=await requireReportAccess(request);const params=new URL(request.url).searchParams,from=params.get('from')||'',to=params.get('to')||'';
  if(!validateReportRange(from,to).valid)throw new BusinessError('فترة المراجعة غير صالحة',400);
  const revision=params.get('revision');
  if(revision!==null&&!/^[1-9]\d{0,9}$/.test(revision))throw new BusinessError('إصدار المراجعة غير صالح',400);
  const scope=and(eq(auditLog.agencyId,agencyId),eq(auditLog.resource,'financial_statement_review'),eq(auditLog.resourceId,from+'/'+to));
  if(revision!==null){
   const [row]=await readForAgency(agencyId,tx=>tx.select({after:auditLog.after}).from(auditLog)
    .where(and(scope,sql`${auditLog.after}->>'revision' = ${revision}`,sql`${auditLog.after} ? 'historicalStatement'`)).limit(1));
   if(!row)throw new BusinessError('النسخة التاريخية غير موجودة',404);
   return NextResponse.json(row.after,{headers:{'Cache-Control':'private, no-store'}});
  }
  const rows=await readForAgency(agencyId,tx=>tx.select({userId:auditLog.userId,createdAt:auditLog.createdAt,before:auditLog.before,
   after:sql<unknown>`${auditLog.after} - 'historicalStatement'`,metadata:auditLog.metadata}).from(auditLog)
   .where(scope).orderBy(desc(auditLog.createdAt)).limit(20));
  return NextResponse.json({history:rows},{headers:{'Cache-Control':'private, no-store'}});
 }catch(error){return failure(error)}
}
