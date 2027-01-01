import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { getTestDb, closeTestDb, SKIP_IF_NO_DB, sql } from './test-db';
import { agencies, users, customers, bookings, chartOfAccounts, journalEntries, journalLines, accountingPeriods } from '@/lib/schema';
import { GET as list, POST as create } from '@/app/api/customers/route';
import { GET as detail, PATCH as edit, DELETE as remove } from '@/app/api/customers/[id]/route';
import { GET as opening, POST as postOpening } from '@/app/api/customers/[id]/opening/route';
import { POST as manualJournal } from '@/app/api/accounting/journal/route';
import { getAgingReport } from '@/lib/ar-aging';
vi.mock('@/lib/db',()=>({get db(){return getTestDb();}}));
vi.mock('@/lib/firebase-admin',()=>({ensureAdminApp:()=>{}}));
vi.mock('firebase-admin/auth',()=>({getAuth:()=>({verifyIdToken:async(token:string)=>{if(!identities[token])throw Error('invalid');return identities[token];}})}));
vi.mock('@/lib/rate-limit',()=>({checkRateLimit:async()=>({success:true}),getClientIp:()=> '127.0.0.1',rateLimitHeaders:()=>({})}));
const a='uat30-'+crypto.randomUUID(),b=a+'b';
const identities:Record<string,{uid:string;agencyId:string;role:string}>={owner:{uid:a,agencyId:a,role:'owner'},owner2:{uid:a+'o2',agencyId:a,role:'owner'},accountant:{uid:a+'ac',agencyId:a,role:'accountant'},agent:{uid:a+'ag',agencyId:a,role:'agent'},viewer:{uid:a+'v',agencyId:a,role:'viewer'},other:{uid:b,agencyId:b,role:'owner'}};
const ctx={params:{id:a+'c'}};
function req(path:string,body?:object,token='owner',method?:string){return new Request('http://localhost/api/'+path,{method:method??(body?'POST':'GET'),headers:{authorization:'Bearer '+token},body:body&&JSON.stringify(body)});}
async function ok(p:Promise<Response>,status=200){const r=await p,d=await r.json();expect(r.status,JSON.stringify(d)).toBe(status);return d;}
async function snapshot(){return ok(opening(req('customers/opening'),ctx));}
async function document(extra:object={}){const s=await snapshot();return {action:'post',date:'2026-01-10',reference:'Approved fixture opening',offsetAccountId:a+'equity',amountHalalas:1234,expectedUpdatedAt:s.customer.updatedAt,idempotencyKey:crypto.randomUUID(),...extra};}
async function report(date='2026-01-10'){return getAgingReport(getTestDb() as never,a,date,null);}
async function entries(){return getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId,a));}
beforeEach(async()=>{
 if(SKIP_IF_NO_DB)return;
 await getTestDb().insert(agencies).values([{id:a,nameAr:'Fixture A',plan:'lifetime',subscriptionStatus:'lifetime'},{id:b,nameAr:'Fixture B',plan:'lifetime',subscriptionStatus:'lifetime'}]);
 await getTestDb().insert(users).values(Object.values(identities).map(i=>({id:i.uid,agencyId:i.agencyId,email:i.uid+'@example.invalid',role:i.role,isActive:true})));
 await getTestDb().insert(customers).values([{id:ctx.params.id,agencyId:a,nameAr:'Old customer',createdAt:new Date('2025-01-01')},{id:b+'c',agencyId:b,nameAr:'Other agency'}]);
 await getTestDb().insert(chartOfAccounts).values([
  {id:a+'ar',agencyId:a,code:'1120',nameAr:'ذمم العملاء',type:'asset'},
  {id:a+'equity',agencyId:a,code:'3200',nameAr:'حقوق ملكية معتمدة',type:'equity'},
  {id:b+'equity',agencyId:b,code:'3200',nameAr:'حساب وكالة أخرى',type:'equity'},
 ]);
});
afterEach(async()=>{if(SKIP_IF_NO_DB)return;for(const t of ['audit_log','idempotency_keys','payments','invoices','booking_lines','bookings','journal_lines','journal_entries','agency_counters','accounting_periods','chart_of_accounts','customers','users'])await sql(`DELETE FROM ${t} WHERE agency_id IN ('${a}','${b}')`);await sql(`DELETE FROM agencies WHERE id IN ('${a}','${b}')`);});
afterAll(closeTestDb);
describe.skipIf(SKIP_IF_NO_DB)('UAT30 prospective opening documents and full customer directory',()=>{
 it('atomically posts new customer + explicit opening; retries replay the same customer and balanced journal',async()=>{
  const body={nameAr:'New opening customer',openingBalanceHalalas:1234,opening:{date:'2026-01-10',reference:'Approved create',offsetAccountId:a+'equity'},idempotencyKey:crypto.randomUUID()};
  const responses=await Promise.all([create(req('customers',body)),create(req('customers',body))]);
  const first=await ok(Promise.resolve(responses[0]!)),second=await ok(Promise.resolve(responses[1]!));
  expect(first.id).toBe(second.id);expect(first.customer.openingBalanceHalalas).toBe(1234);expect(await entries()).toHaveLength(1);
  const lines=await getTestDb().select().from(journalLines).where(eq(journalLines.agencyId,a));
  expect(lines.map(l=>[l.accountCode,l.debitHalalas,l.creditHalalas]).sort()).toEqual([['1120',1234,0],['3200',0,1234]]);
  expect((await report()).reconciliation).toMatchObject({openingBalanceHalalas:1234,subledgerTotal:1234,glReceivableBalance:1234,difference:0,reconciled:true});
  expect((await report('2026-01-09')).reconciliation).toMatchObject({openingBalanceHalalas:0,glReceivableBalance:0,difference:0});
 });
 it('rejects a nonzero opening without a posting document and rolls back failed customer + key',async()=>{
  await ok(create(req('customers',{nameAr:'Invalid',openingBalanceHalalas:1234})),400);
  const body={nameAr:'Bad offset',openingBalanceHalalas:1234,opening:{date:'2026-01-10',reference:'Approved',offsetAccountId:b+'equity'},idempotencyKey:crypto.randomUUID()};
  await ok(create(req('customers',body)),422);expect((await getTestDb().select().from(customers).where(eq(customers.agencyId,a)))).toHaveLength(1);expect(await entries()).toHaveLength(0);
  await ok(create(req('customers',{...body,opening:{...body.opening,offsetAccountId:a+'equity'}})));
 });
 it('serializes independent simultaneous requests, isolates actor replays and rejects stale opening versions',async()=>{
  const first=await document(),second={...first,idempotencyKey:crypto.randomUUID()};
  const results=await Promise.all([postOpening(req('customers/opening',first),ctx),postOpening(req('customers/opening',second),ctx)]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);expect(await entries()).toHaveLength(1);
  const winning=results[0]!.status===200?first:second;
  await ok(postOpening(req('customers/opening',winning),ctx));
  await ok(postOpening(req('customers/opening',winning,'owner2'),ctx),409);
  await ok(postOpening(req('customers/opening',await document()),ctx),409);
 });
 it('preserves dated history through reversal and replacement, including report cutoffs and delete guards',async()=>{
  await ok(postOpening(req('customers/opening',await document()),ctx));
  await ok(postOpening(req('customers/opening',await document({action:'reverse',date:'2026-01-20'})),ctx));
  expect((await snapshot()).customer.openingBalanceHalalas).toBe(0);
  expect((await report('2026-01-15')).reconciliation).toMatchObject({openingBalanceHalalas:1234,glReceivableBalance:1234,difference:0});
  expect((await report('2026-01-20')).reconciliation).toMatchObject({openingBalanceHalalas:0,glReceivableBalance:0,difference:0});
  await ok(postOpening(req('customers/opening',await document({action:'reverse',date:'2026-01-21'})),ctx),409);
  await ok(postOpening(req('customers/opening',await document({date:'2026-01-09'})),ctx),409);
  await ok(remove(req('customers/id',undefined,'owner','DELETE'),ctx),422);
  await ok(postOpening(req('customers/opening',await document({date:'2026-01-21',amountHalalas:2222})),ctx));
  expect((await report('2026-01-21')).reconciliation).toMatchObject({openingBalanceHalalas:2222,glReceivableBalance:2222,difference:0});
  expect((await ok(detail(req('customers/id'),ctx))).openingEntries).toHaveLength(3);
 });
 it('leaves legacy balances disclosed, refuses silent field edits and requires exact explicit approval before posting',async()=>{
  await getTestDb().update(customers).set({openingBalanceHalalas:2222}).where(eq(customers.id,ctx.params.id));
  expect((await report()).reconciliation).toMatchObject({openingBalanceHalalas:2222,glReceivableBalance:0,difference:-2222});
  await ok(edit(req('customers/id',{openingBalanceHalalas:1234},'owner','PATCH'),ctx),422);
  await ok(postOpening(req('customers/opening',await document({amountHalalas:2222})),ctx),409);
  await ok(postOpening(req('customers/opening',await document({amountHalalas:1234,approveLegacyOpening:true})),ctx),409);
  expect(await entries()).toHaveLength(0);
  await ok(postOpening(req('customers/opening',await document({amountHalalas:2222,approveLegacyOpening:true})),ctx));
  expect((await report()).reconciliation).toMatchObject({difference:0,reconciled:true});
 });
 it('enforces finance role, own agency, active/direct equity, document validation and closed periods',async()=>{
  for(const source of ['customer_opening','customer_opening_reversal'])await ok(manualJournal(req('accounting/journal',{source})),400);
  for(const token of ['agent','viewer']){
   await ok(opening(req('customers/opening',undefined,token),ctx),403);
   await ok(postOpening(req('customers/opening',await document(),token),ctx),403);
  }
  await ok(opening(req('customers/opening',undefined,'other'),ctx),404);
  await ok(postOpening(req('customers/opening',await document(),'other'),ctx),404);
  for(const patch of [{date:'2099-01-01'},{date:'2026-02-30'},{reference:''},{amountHalalas:0},{amountHalalas:1.5}])await ok(postOpening(req('customers/opening',await document(patch)),ctx),400);
  for(const offsetAccountId of [a+'ar',b+'equity','missing'])await ok(postOpening(req('customers/opening',await document({offsetAccountId})),ctx),422);
  await getTestDb().update(chartOfAccounts).set({allowDirectEntry:false}).where(eq(chartOfAccounts.id,a+'equity'));
  await ok(postOpening(req('customers/opening',await document()),ctx),422);
  await getTestDb().update(chartOfAccounts).set({allowDirectEntry:true}).where(eq(chartOfAccounts.id,a+'equity'));
  await getTestDb().insert(accountingPeriods).values({id:a+'period',agencyId:a,periodYear:2026,periodMonth:1,isLocked:true});
  await ok(postOpening(req('customers/opening',await document()),ctx),422);expect(await entries()).toHaveLength(0);
 });
 it.each([49,50,51,100,1000])('returns complete totals, global search and stable pages for %i customers',async n=>{
  await getTestDb().insert(customers).values(Array.from({length:n-1},(_,i)=>({id:a+'volume'+String(i).padStart(4,'0'),agencyId:a,nameAr:'Volume '+i,createdAt:new Date('2026-01-01'),email:i===0?'literal%_@example.invalid':null})));
  await getTestDb().insert(bookings).values([{id:a+'bk1',agencyId:a,bookingNumber:'B1',serviceType:'other',customerId:ctx.params.id,totalPriceHalalas:1234,status:'confirmed'},{id:a+'bk2',agencyId:a,bookingNumber:'B2',serviceType:'other',customerId:ctx.params.id,totalPriceHalalas:99999999,status:'cancelled'},{id:b+'bk',agencyId:b,bookingNumber:'B3',serviceType:'other',customerId:b+'c',totalPriceHalalas:987654321}]);
  const first=await ok(list(req('customers')));expect(first.customers).toHaveLength(Math.min(50,n));expect(first.pagination).toMatchObject({total:n,totalPages:Math.ceil(n/50)});expect(first.summary).toMatchObject({total:n,active:n,totalSpentHalalas:1234,bookingCount:1,averageSpentHalalas:1234/n});
  const all=[...first.customers];for(let page=2;page<=first.pagination.totalPages;page++)all.push(...(await ok(list(req('customers?page='+page)))).customers);
  expect(new Set(all.map(c=>c.id)).size).toBe(n);expect(all[all.length-1].id).toBe(ctx.params.id);
  const found=await ok(list(req('customers?q=Old')));expect(found.customers.map((c:{id:string})=>c.id)).toEqual([ctx.params.id]);expect(found.summary.total).toBe(1);
  expect((await ok(list(req('customers?sort=spent')))).customers[0].id).toBe(ctx.params.id);
  expect((await ok(list(req('customers?sort=bookings')))).customers[0].id).toBe(ctx.params.id);
  expect((await ok(list(req('customers?q='+encodeURIComponent('%_'))))).pagination.total).toBe(1);
  expect((await ok(list(req('customers?q=Other')))).customers).toHaveLength(0);
 });
 it('scopes archived totals, caps page size, validates sort and redacts financial opening fields from agents',async()=>{
  await getTestDb().update(customers).set({isActive:false,openingBalanceHalalas:2222}).where(eq(customers.id,ctx.params.id));
  expect((await ok(list(req('customers')))).pagination.total).toBe(0);
  const all=await ok(list(req('customers?showAll=true&limit=1000')));expect(all.pagination).toMatchObject({total:1,pageSize:200});expect(all.summary.active).toBe(0);
  const agent=await ok(list(req('customers?showAll=true',undefined,'agent')));expect(agent.customers[0]).not.toHaveProperty('openingBalanceHalalas');
  await ok(list(req('customers?sort=unknown')),400);
 });
});
