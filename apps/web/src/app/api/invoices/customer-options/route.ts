import { NextResponse } from 'next/server';
import { and,eq,ilike,or } from 'drizzle-orm';
import { verifyAuth,handleApiError,BusinessError } from '@/lib/api-auth';
import { readForAgency } from '@/lib/db-context';
import { customers } from '@/lib/schema';
/** Invoice permission permits buyer lookup, without customer statements or write access. */
export async function GET(request:Request){
 try{
  const {agencyId}=await verifyAuth(request);const url=new URL(request.url),id=url.searchParams.get('id'),q=(url.searchParams.get('q')??'').trim().slice(0,150);
  return await readForAgency(agencyId,async tx=>{
   if(id){const [customer]=await tx.select({id:customers.id,nameAr:customers.nameAr,nameEn:customers.nameEn,phone:customers.phone,vatNumber:customers.vatNumber,nationalAddress:customers.nationalAddress}).from(customers).where(and(eq(customers.agencyId,agencyId),eq(customers.id,id),eq(customers.isActive,true))).limit(1);if(!customer)throw new BusinessError('العميل غير موجود',404);return NextResponse.json({customer});}
   const pattern='%'+q.replace(/[\\%_]/g,'\\$&')+'%';
   const rows=await tx.select({id:customers.id,nameAr:customers.nameAr,nameEn:customers.nameEn,phone:customers.phone,vatNumber:customers.vatNumber}).from(customers).where(and(eq(customers.agencyId,agencyId),eq(customers.isActive,true),or(ilike(customers.nameAr,pattern),ilike(customers.nameEn,pattern),ilike(customers.phone,pattern)))).orderBy(customers.nameAr).limit(8);
   return NextResponse.json({customers:rows});
  });
 }catch(error){return handleApiError(error,'invoice_buyer_lookup_failed');}
}
