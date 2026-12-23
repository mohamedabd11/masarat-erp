import { afterAll,afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb,closeTestDb,SKIP_IF_NO_DB,sql } from './test-db';
import { agencies,users,agencyFeatures,bookings,invoices,quotes,supplierPayments,suppliers,journalEntries,journalLines } from '@/lib/schema';
import { GET as listBookings } from '@/app/api/bookings/route';
import { GET as listQuotes,POST as createQuote } from '@/app/api/quotes/route';
import { PATCH as changeQuote } from '@/app/api/quotes/[id]/route';
import { POST as convertQuote } from '@/app/api/quotes/[id]/convert/route';
import { POST as createBsp } from '@/app/api/bsp/billings/route';
import { GET as supplierReport } from '@/app/api/reports/supplier-profitability/route';
vi.mock('@/lib/db',()=>({get db(){return getTestDb();}}));
vi.mock('@/lib/firebase-admin',()=>({ensureAdminApp:()=>{}}));
vi.mock('firebase-admin/auth',()=>({getAuth:()=>({verifyIdToken:async(token:string)=>{const x=identities[token];if(!x)throw Error('invalid');return x;},getUser:async(uid:string)=>{const x=Object.values(identities).find(x=>x.uid===uid)!;return{uid,disabled:false,customClaims:{agencyId:x.agencyId,role:x.role}};}})}));
const root='p0-'+crypto.randomUUID(),a=root+'a',b=root+'b';
const identities:Record<string,{uid:string;agencyId:string;role:string}>={owner:{uid:a,agencyId:a,role:'owner'},other:{uid:b,agencyId:b,role:'admin'},agent:{uid:a+'agent',agencyId:a,role:'agent'}};
function request(path:string,body?:object,token='owner'){return new Request('http://localhost/api/'+path,{method:body?'POST':'GET',headers:{authorization:'Bearer '+token},body:body&&JSON.stringify(body)});}
async function ok(p:Promise<Response>,status=200){const r=await p,d=await r.json();expect(r.status,JSON.stringify(d)).toBe(status);return d;}
async function seedBookings(n:number){
 const records=Array.from({length:n},(_,i)=>({id:a+'-booking-'+i,agencyId:a,bookingNumber:i===0?'BK-OLD':'BK-'+i,serviceType:i%2?'hotel':'transfer',customerNameAr:i===0?'العميل القديم':'عميل '+i,customerNameEn:'Customer '+i,notes:i===0?'literal %_ note':'',totalPriceHalalas:100+i,paidHalalas:i,status:i>0&&i%7===0?'cancelled':'confirmed',createdAt:new Date(Date.UTC(2025,11,31,21,1,i))}));
 await getTestDb().insert(bookings).values(records);
 await getTestDb().insert(bookings).values({id:b+'book',agencyId:b,bookingNumber:'BK-OLD-FOREIGN',serviceType:'hotel',totalPriceHalalas:999999});return records;
}
beforeEach(async()=>{if(SKIP_IF_NO_DB)return;await getTestDb().insert(agencies).values([{id:a,nameAr:'اختبار A',subscriptionStatus:'active'},{id:b,nameAr:'اختبار B',subscriptionStatus:'active'}]);await getTestDb().insert(users).values(Object.values(identities).map(x=>({id:x.uid,agencyId:x.agencyId,email:x.uid+'@example.invalid',role:x.role,isActive:true})));});
afterEach(async()=>{if(SKIP_IF_NO_DB)return;for(const table of ['audit_log','idempotency_keys','agency_features','bsp_billings','supplier_payments','invoices','quotes','bookings','suppliers','journal_lines','journal_entries','agency_counters','users'])await sql(`DELETE FROM ${table} WHERE agency_id IN ('${a}','${b}')`);await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`);});
afterAll(closeTestDb);
describe.skipIf(SKIP_IF_NO_DB)('UAT27 P0: full-scope lists, platform feature enforcement and accounting validation',()=>{
 it('blocks reads and every quote mutation with the same live session after revocation, restores old records and keeps the other agency usable',async()=>{
  await getTestDb().insert(quotes).values({id:a+'quote',agencyId:a,quoteNumber:'Q-OLD',customerName:'Old',status:'draft'});
  expect((await ok(listQuotes(request('quotes')))).quotes).toHaveLength(1);
  await getTestDb().insert(agencyFeatures).values({id:a+'revoke',agencyId:a,featureKey:'quotes',overrideType:'revoke',enabledBy:a});
  await ok(listQuotes(request('quotes')),403);await ok(createQuote(request('quotes',{})),403);
  await ok(changeQuote(request('quotes/'+a+'quote',{status:'sent'}),{params:{id:a+'quote'}}),403);
  await ok(convertQuote(request('quotes/'+a+'quote/convert',{}),{params:{id:a+'quote'}}),403);
  expect((await ok(listQuotes(request('quotes',undefined,'other')))).quotes).toEqual([]);
  expect((await getTestDb().select().from(quotes).where(eq(quotes.agencyId,a)))).toHaveLength(1);
  await getTestDb().update(agencyFeatures).set({overrideType:'grant'}).where(eq(agencyFeatures.id,a+'revoke'));
  expect((await ok(listQuotes(request('quotes')))).quotes[0].quoteNumber).toBe('Q-OLD');
 });
 it.each([49,50,51,100,1000])('covers every booking, summary and search beyond the boundary %i',async n=>{
  const input=await seedBookings(n),first=await ok(listBookings(request('bookings?limit=50')));
  expect(first.pagination.total).toBe(n);expect(first.bookings).toHaveLength(Math.min(n,50));
  expect(first.summary.total).toBe(n);expect(first.summary.revenueHalalas).toBe(input.filter(x=>x.status!=='cancelled').reduce((s,x)=>s+x.totalPriceHalalas,0));
  const ids=first.bookings.map((x:{id:string})=>x.id);
  for(let page=2;page<=first.pagination.totalPages;page++){const next=await ok(listBookings(request('bookings?limit=50&page='+page)));expect(next.summary).toEqual(first.summary);ids.push(...next.bookings.map((x:{id:string})=>x.id));}
  expect(ids).toHaveLength(n);expect(new Set(ids).size).toBe(n);
  const searched=await ok(listBookings(request('bookings?q=BK-OLD')));expect(searched.pagination.total).toBe(1);expect(searched.bookings[0].id).toBe(a+'-booking-0');
  expect((await ok(listBookings(request('bookings?q=%25_')))).pagination.total).toBe(1);
  expect((await ok(listBookings(request('bookings?from=2026-01-01&to=2026-01-01')))).pagination.total).toBe(n);
  const cancelled=await ok(listBookings(request('bookings?status=cancelled')));expect(cancelled.pagination.total).toBe(input.filter(x=>x.status==='cancelled').length);
  await ok(listBookings(request('bookings?from=2026-02-01&to=2026-01-01')),400);
 });
 it('selects one invoice per booking and keeps invoice totals private when the platform revokes invoices',async()=>{
  await seedBookings(1);
  await getTestDb().insert(invoices).values({id:a+'active',agencyId:a,bookingId:a+'-booking-0',invoiceNumber:'active',status:'issued',issueDate:'2026-01-01',subtotalHalalas:100,totalHalalas:100});
  const page=await ok(listBookings(request('bookings')));expect(page.bookings).toHaveLength(1);expect(page.bookings[0].invoiceId).toBe(a+'active');
  await getTestDb().insert(agencyFeatures).values({id:a+'invoices-off',agencyId:a,featureKey:'invoices',overrideType:'revoke',enabledBy:a});
  const redacted=await ok(listBookings(request('bookings')));expect(redacted.summary).not.toHaveProperty('paidHalalas');expect(redacted.bookings[0]).not.toHaveProperty('invoiceId');
 });
 it('rejects BSP 71 when 100 - 20 - 10 = 70 without a partial ledger, and posts the correct 70',async()=>{
  const body={billingPeriod:'2026-12',totalSalesHalalas:10000,totalRefundsHalalas:2000,totalCommissionHalalas:1000,netRemitHalalas:7100,dueDate:'2027-01-01'};
  await ok(createBsp(request('bsp/billings',body)),400);
  expect(await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId,a))).toEqual([]);
  const created=await ok(createBsp(request('bsp/billings',{...body,netRemitHalalas:7000})));
  const lines=await getTestDb().select().from(journalLines).where(eq(journalLines.entryId,created.journalEntryId));
  expect(lines.map(x=>[x.accountCode,x.debitHalalas,x.creditHalalas])).toEqual([['1350',7000,0],['2150',0,7000]]);
 });
 it('nets a supplier reversal and cancelled cheque instead of treating their return rows as cost',async()=>{
  await getTestDb().insert(bookings).values({id:a+'book',agencyId:a,bookingNumber:'B1',serviceType:'transfer',totalPriceHalalas:12000,costPriceHalalas:7000,status:'confirmed'});
  await getTestDb().insert(suppliers).values({id:a+'supplier',agencyId:a,nameAr:'المورد'});
  for(const [i,amount,status,isRefund] of [[1,3000,'completed','false'],[2,4100,'reversed','false'],[3,4100,'completed','true'],[4,4000,'completed','false'],[5,1500,'reversed','false'],[6,1500,'completed','true'],[7,900,'cancelled','false']] as const)await getTestDb().insert(supplierPayments).values({id:a+'p'+i,agencyId:a,supplierId:a+'supplier',supplierName:'المورد',bookingId:a+'book',amountHalalas:amount,status,isRefund,method:i>=5?'check':'cash',date:'2026-12-22'});
  const report=await ok(supplierReport(request('reports/supplier-profitability?from=2026-01-01&to=2026-12-31')));
  expect(report.rows).toEqual([expect.objectContaining({totalRevenue:12000,totalCost:7000,totalProfit:5000,paymentCount:2,bookingCount:1})]);
 });
});
