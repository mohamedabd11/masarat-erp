import { NextResponse } from 'next/server';
import { and, eq, desc, gte, lte, ne, sql } from 'drizzle-orm';
import { requireReportAccess } from '@/lib/report-access';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { readForAgency, withAgencyContext } from '@/lib/db-context';
import { auditLog, chartOfAccounts, financialReviews, journalEntries, journalLines } from '@/lib/schema';
import { financialReviewSchema, FINANCIAL_CLASSIFICATIONS } from '@/lib/financial-review-model';
import { readFinancialReview } from '@/lib/financial-review-store';
import { validateReportRange } from '@/lib/report-dates';
import { z } from 'zod';

function failure(error:unknown){if(error instanceof ApiAuthError||error instanceof BusinessError)return NextResponse.json({error:error.message},{status:error.status});console.error(JSON.stringify({event:'financial_review_failed',errorType:error instanceof Error?error.name:'unknown'}));return NextResponse.json({error:'تعذر إكمال مراجعة القوائم مؤقتًا'},{status:500})}
const bodySchema=z.object({period:z.object({from:z.string(),to:z.string()}).strict(),expectedRevision:z.number().int().min(0).max(2147483646),reason:z.string().trim().min(3).max(1000),review:financialReviewSchema}).strict();
export async function PATCH(request:Request){
 try{
  const {agencyId,uid}=await requireReportAccess(request);
  const raw=await request.text();if(Buffer.byteLength(raw,'utf8')>1_000_000)throw new BusinessError('حجم مراجعة القوائم يتجاوز الحد',413);
  let body:unknown;try{body=JSON.parse(raw)}catch{throw new BusinessError('بيانات المراجعة ليست JSON صالحًا',400)}
  const parsed=bodySchema.safeParse(body);
  if(!parsed.success)throw new BusinessError('بيانات مراجعة القوائم أو مراجعها غير صالحة',400);
  const {period,expectedRevision,reason,review}=parsed.data;
  if(!validateReportRange(period.from,period.to).valid)throw new BusinessError('فترة المراجعة غير صالحة',400);
  const result=await withAgencyContext(agencyId,async tx=>{
   await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`financial-review:${agencyId}:${period.from}:${period.to}`},0))`);
   const before=await readFinancialReview(tx,agencyId,period);
   if(before.revision!==expectedRevision)throw new BusinessError('تغيرت المراجعة. أعد تحميلها قبل الحفظ',409);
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
   const after={revision,updatedBy:uid,updatedAt:updatedAt.toISOString(),review};
   await tx.insert(financialReviews).values({agencyId,...period,revision,review,updatedBy:uid,updatedAt}).onConflictDoUpdate({target:[financialReviews.agencyId,financialReviews.from,financialReviews.to],set:{revision,review,updatedBy:uid,updatedAt}});
   await tx.insert(auditLog).values({id:crypto.randomUUID(),agencyId,userId:uid,action:'update',resource:'financial_statement_review',resourceId:period.from+'/'+period.to,before,after,metadata:{reason,presentationOnly:true}});
   return after;
  });
  return NextResponse.json(result,{headers:{'Cache-Control':'private, no-store'}});
 }catch(error){return failure(error)}
}
export async function GET(request:Request){
 try{
  const {agencyId}=await requireReportAccess(request);const params=new URL(request.url).searchParams,from=params.get('from')||'',to=params.get('to')||'';
  if(!validateReportRange(from,to).valid)throw new BusinessError('فترة المراجعة غير صالحة',400);
  const rows=await readForAgency(agencyId,tx=>tx.select({userId:auditLog.userId,createdAt:auditLog.createdAt,before:auditLog.before,after:auditLog.after,metadata:auditLog.metadata}).from(auditLog)
   .where(and(eq(auditLog.agencyId,agencyId),eq(auditLog.resource,'financial_statement_review'),eq(auditLog.resourceId,from+'/'+to))).orderBy(desc(auditLog.createdAt)).limit(20));
  return NextResponse.json({history:rows},{headers:{'Cache-Control':'private, no-store'}});
 }catch(error){return failure(error)}
}
