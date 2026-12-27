import { and,eq } from 'drizzle-orm';
import { customers } from '@/lib/schema';
import { NextResponse } from 'next/server';
import { verifyAuth, handleApiError, BusinessError, assertRole, ROLES_ACCOUNTANT_UP } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { readOpeningHistory, postCustomerOpening, assertOpeningAccess, type OpeningInput } from '@/lib/customer-opening';
import { postOnce } from '@/lib/post-once';
export async function GET(request:Request,{params}:{params:{id:string}}){
 try{const auth=await verifyAuth(request);assertOpeningAccess(auth);return await readForAgency(auth.agencyId,async tx=>{const [customer]=await tx.select({openingBalanceHalalas:customers.openingBalanceHalalas,updatedAt:customers.updatedAt}).from(customers).where(and(eq(customers.id,params.id),eq(customers.agencyId,auth.agencyId)));if(!customer)throw new BusinessError('العميل غير موجود',404);return NextResponse.json({customer,entries:await readOpeningHistory(tx,auth.agencyId,params.id)});});}catch(error){return handleApiError(error,'customer_opening_read_failed');}
}
export async function POST(request:Request,{params}:{params:{id:string}}){
 try{const auth=await verifyAuth(request);assertRole(auth.role,[...ROLES_ACCOUNTANT_UP]);assertOpeningAccess(auth);const body=await request.json() as OpeningInput&{action?:'post'|'reverse';idempotencyKey?:string};
  if(!['post','reverse'].includes(body.action??''))throw new BusinessError('إجراء الرصيد الافتتاحي غير صالح',400);
  const intent={...body,customerId:params.id,createdByUid:auth.uid};
  const {result}=await postOnce(auth.agencyId,'customerOpening',intent,tx=>postCustomerOpening(tx,auth,params.id,body,body.action));
  return NextResponse.json({success:true,...result});
 }catch(error){return handleApiError(error,'customer_opening_post_failed');}
}
