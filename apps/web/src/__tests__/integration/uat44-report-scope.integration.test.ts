import {afterAll,afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {eq} from 'drizzle-orm';
import {getTestDb,closeTestDb,SKIP_IF_NO_DB,sql} from './test-db';
import {agencies,customers,bookings,invoices,supplierPayments} from '@/lib/schema';
import {GET as list} from '@/app/api/bookings/route';
import {GET as directory} from '@/app/api/customers/route';
import {GET as supplierReport} from '@/app/api/reports/supplier-profitability/route';
vi.mock('@/lib/db',()=>({get db(){return getTestDb();}}));
vi.mock('@/lib/api-auth',async load=>({...await load<typeof import('@/lib/api-auth')>(),verifyAuth:async(request:Request)=>({uid:'synthetic',agencyId:a,role:request.headers.get('x-role')??'owner',permissions:request.headers.get('x-role')==='agent'?['bookings']:null})}));
vi.mock('@/lib/report-access',()=>({requireReportAccess:async()=>({agencyId:a})}));
let a:string,b:string;
const req=(query='',role='owner')=>new Request('http://localhost/api/bookings?'+query,{headers:{'x-role':role}});
async function ok(p:Promise<Response>){const r=await p,d=await r.json();expect(r.status,JSON.stringify(d)).toBe(200);return d;}
describe.skipIf(SKIP_IF_NO_DB)('UAT43 scope and undefined supplier percentages',()=>{
 beforeEach(async()=>{a='uat44-'+crypto.randomUUID();b=a+'-B';const db=getTestDb();await db.insert(agencies).values([{id:a,nameAr:'Synthetic A'},{id:b,nameAr:'Synthetic B'}]);await db.insert(customers).values([{id:a+'active',agencyId:a,nameAr:'Active',isActive:true},{id:a+'inactive',agencyId:a,nameAr:'Inactive',isActive:false},{id:b+'customer',agencyId:b,nameAr:'FOREIGN'}]);
 await db.insert(bookings).values([
 {id:a+'active',agencyId:a,bookingNumber:'BK-ACTIVE',customerId:a+'active',status:'confirmed',serviceType:'hotel',totalPriceHalalas:630165,paidHalalas:100,createdAt:new Date('2026-12-01T12:00Z')},
 {id:a+'inactive',agencyId:a,bookingNumber:'BK-INACTIVE',customerId:a+'inactive',status:'completed',serviceType:'flight',totalPriceHalalas:200,createdAt:new Date('2026-12-02T12:00Z')},
 {id:a+'guest',agencyId:a,bookingNumber:'BK-GUEST',status:'confirmed',serviceType:'hotel',totalPriceHalalas:99999999,createdAt:new Date('2026-12-03T12:00Z')},
 {id:a+'cancel',agencyId:a,bookingNumber:'BK-CANCEL',customerId:a+'active',status:'cancelled',serviceType:'hotel',totalPriceHalalas:5555,createdAt:new Date('2026-12-04T12:00Z')},
 {id:b+'private',agencyId:b,bookingNumber:'FOREIGN',customerId:b+'customer',status:'confirmed',serviceType:'hotel',totalPriceHalalas:888888,createdAt:new Date('2026-12-05T12:00Z')},
 ]);});
 afterEach(async()=>{for(const t of ['supplier_payments','invoices','bookings','customers'])await sql(`DELETE FROM ${t} WHERE agency_id IN ('${a}','${b}')`);await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`);});afterAll(closeTestDb);
 it('reconciles active, inactive and unlinked values exactly, excludes cancelled, and leaves records unchanged',async()=>{
 const before=await getTestDb().select().from(bookings).where(eq(bookings.agencyId,a));const d=await ok(list(req('limit=2')));expect(d.summary.revenueHalalas).toBe(100630364);expect(d.summary.scope).toEqual({linkedActive:{count:1,valueHalalas:630165},linkedInactive:{count:1,valueHalalas:200},unlinked:{count:1,valueHalalas:99999999},cancelled:{count:1,valueHalalas:5555}});
 expect(Object.entries(d.summary.scope).filter(([k])=>k!=='cancelled').reduce((n,[,v])=>n+(v as {valueHalalas:number}).valueHalalas,0)).toBe(d.summary.revenueHalalas);
 const c=await ok(directory(req()));expect(c.summary.totalSpentHalalas).toBe(d.summary.scope.linkedActive.valueHalalas);expect((await ok(directory(req('showAll=true')))).summary.totalSpentHalalas).toBe(630365);
 expect(await getTestDb().select().from(bookings).where(eq(bookings.agencyId,a))).toEqual(before);
 });
 it.each(['q=BK-GUEST','type=hotel&from=2026-12-03&to=2026-12-04','customTypeId=absent'])('applies the same %s scope to summary and every paginated row',async query=>{
 const d=await ok(list(req(query+'&limit=1'))),all=[...d.bookings];for(let page=2;page<=d.pagination.totalPages;page++)all.push(...(await ok(list(req(query+'&limit=1&page='+page)))).bookings);
 expect(new Set(all.map(r=>r.id)).size).toBe(d.pagination.total);expect(all.some(r=>r.agencyId===b)).toBe(false);expect(all.filter(r=>r.status!=='cancelled').reduce((n,r)=>n+r.totalPriceHalalas,0)).toBe(d.summary.revenueHalalas);
 });
 it('keeps all-status summary counts while explicitly filtering rows by status',async()=>{const d=await ok(list(req('status=cancelled')));expect(d.bookings).toHaveLength(1);expect(d.summary.total).toBe(4);expect(d.summary.scope.cancelled.count).toBe(1);});
 it('does not leak customer directory state or invoice collections to bookings-only agents',async()=>{const d=await ok(list(req('','agent')));expect(d.summary.scope).toBeUndefined();expect(d.summary.paidHalalas).toBeUndefined();expect(d.bookings.every((r:Record<string,unknown>)=>r.customerLinkState===undefined&&r.linkedCustomerActive===undefined&&r.invoiceId===undefined&&r.paidHalalas===undefined)).toBe(true);});
 it('retains the existing one-original-invoice constraint and never joins credit notes into booking pages',async()=>{
 await getTestDb().insert(invoices).values([{id:a+'old',agencyId:a,bookingId:a+'active',invoiceNumber:'INV-OLD',issueDate:'2026-12-10',status:'cancelled',type:'388'},{id:a+'note',agencyId:a,bookingId:a+'active',invoiceNumber:'CN',issueDate:'2026-12-12',type:'381'}]);
 try { await getTestDb().insert(invoices).values({id:a+'new',agencyId:a,bookingId:a+'active',invoiceNumber:'INV-NEW',issueDate:'2026-12-11',type:'388'});throw Error('Unique constraint missing'); } catch(error) { expect((error as {cause?:{code:string};code?:string}).cause?.code ?? (error as {code?:string}).code).toBe('23505'); }
 const all=[];for(let page=1;page<=4;page++)all.push(...(await ok(list(req('limit=1&page='+page)))).bookings);expect(all).toHaveLength(4);expect(new Set(all.map(r=>r.id)).size).toBe(4);expect(all.find(r=>r.id===a+'active').invoiceNumber).toBe('INV-OLD');
 });
 it('reports undefined percent as null for cash without bookings, including advances and reversals',async()=>{
 await getTestDb().insert(supplierPayments).values([{id:a+'cash',agencyId:a,supplierName:'No bookings',amountHalalas:40000,status:'completed',method:'cash',date:'2026-12-20'},{id:a+'reverse',agencyId:a,supplierName:'No bookings',amountHalalas:4634,status:'completed',isRefund:'true',method:'cash',date:'2026-12-21'},{id:b+'cash',agencyId:b,supplierName:'FOREIGN',amountHalalas:99999,status:'completed',method:'cash',date:'2026-12-20'}]);
 const d=await ok(supplierReport(req('from=2026-01-01&to=2026-12-31')));expect(d.rows).toHaveLength(1);expect(d.rows[0]).toMatchObject({totalRevenue:0,totalCost:35366,totalProfit:-35366,marginPct:null});expect(d.totals).toMatchObject({totalCost:35366,totalProfit:-35366,marginPct:null});
 });
});
