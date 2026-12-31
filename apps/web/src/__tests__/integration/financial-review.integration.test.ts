import {financialEquityComparisons} from '@/lib/financial-equity-presentation';
import {financialDraftComparisons} from '@/lib/financial-draft-presentation';
import {readFileSync} from 'node:fs';
import {beforeEach,afterEach,afterAll,describe,it,expect,vi} from 'vitest';
import {eq} from 'drizzle-orm';
import {getTestDb,closeTestDb,SKIP_IF_NO_DB,sql} from './test-db';
import {agencies,chartOfAccounts,journalEntries,journalLines,auditLog,financialReviews,agencyFeatures} from '@/lib/schema';
import {GET as draft} from '@/app/api/reports/financial-statements/route';
import {PATCH as save,GET as history} from '@/app/api/reports/financial-statements/review/route';
import {GET as pl} from '@/app/api/reports/pl/route';
import {emptyFinancialReview,FINANCIAL_NOTES,type HistoricalBasis} from '@/lib/financial-review-model';
let agencyId:string,role:string;
vi.mock('@/lib/db',()=>({get db(){return getTestDb()}}));
vi.mock('@/lib/api-auth',async load=>({...await load<typeof import('@/lib/api-auth')>(),verifyAuth:async()=>({uid:'isolated-reviewer',agencyId,role})}));
const period={from:'2026-01-01',to:'2026-12-31'};
const datedOpening=(effectiveOn:string):HistoricalBasis=>({method:'dated_chart_opening',effectiveOn,ledgerReference:'Dated test ledger',classificationReference:'Test period classes',approvalReference:'Recorded synthetic decision'});
const get=()=>new Request('http://localhost/api?'+new URLSearchParams(period));
async function json(call:Promise<Response>,status=200){const res=await call,data=await res.json();expect(res.status,JSON.stringify(data)).toBe(status);return data}
async function account(code:string,type:string,opening=0,subType:string|null=null){await getTestDb().insert(chartOfAccounts).values({id:agencyId+code,agencyId,code,type,nameAr:'اصطناعي '+code,nameEn:'Synthetic '+code,openingBalanceHalalas:opening,subType})}
async function entry(dr:string,cr:string,amount:number,date='2026-12-31',source='manual'){
 const id=crypto.randomUUID();await getTestDb().insert(journalEntries).values({id,agencyId,entryNumber:id,date,source,isPosted:true,totalDebitHalalas:amount,totalCreditHalalas:amount});await getTestDb().insert(journalLines).values([{id:id+'d',entryId:id,agencyId,accountCode:dr,debitHalalas:amount},{id:id+'c',entryId:id,agencyId,accountCode:cr,creditHalalas:amount}]);return id;
}
function patch(review=emptyFinancialReview(),expectedRevision=0,extra={}){return save(new Request('http://localhost/api/reports/financial-statements/review',{method:'PATCH',body:JSON.stringify({period,expectedRevision,reason:'Isolated fixture review; not professional approval',review,...extra})}))}
async function beforeSnapshot(){return {chart:await getTestDb().select().from(chartOfAccounts).where(eq(chartOfAccounts.agencyId,agencyId)),entries:await getTestDb().select().from(journalEntries).where(eq(journalEntries.agencyId,agencyId)),lines:await getTestDb().select().from(journalLines).where(eq(journalLines.agencyId,agencyId))}}
describe.skipIf(SKIP_IF_NO_DB)('period-scoped financial review on isolated PostgreSQL',()=>{
 beforeEach(async()=>{agencyId='r02-review-'+crypto.randomUUID();role='accountant';await getTestDb().insert(agencies).values({id:agencyId,nameAr:'وكالة اصطناعية'});});
 afterEach(async()=>{await sql(`DELETE FROM agencies WHERE id='${agencyId}'`)});afterAll(closeTestDb);
 it('classifies comparisons, closing, owner movements, reserves and OCI without changing a journal, chart or balance',async()=>{
  for(const [code,type,opening,subtype]of [['1100','asset',100000,'current_asset'],['3100','equity',100000,'equity'],['3200','equity',0,'equity'],['3300','equity',0,'equity'],['3301','equity',0,'equity'],['4100','revenue',0,null],['4900','revenue',0,null],['5000','expense',0,null],['6100','expense',0,null],['1600','asset',0,'non_current_asset'],['2700','liability',0,'non_current_liability']] as const)await account(code,type,opening,subtype);
  await entry('1100','4100',20000,'2025-12-31');await entry('5000','1100',5000,'2025-12-31');await entry('4100','3200',20000,'2025-12-31','closing');await entry('3200','5000',5000,'2025-12-31','closing');
  await entry('1100','4100',40000);await entry('5000','1100',10000);await entry('6100','1100',5000);await entry('1100','4900',500);
  const owner=await entry('1100','3100',15000),distribution=await entry('3200','1100',3000),reserve=await entry('3200','3300',2000),oci=await entry('1600','3301',4000);
  await entry('1600','2700',5000);await entry('4100','3200',40000,period.to,'closing');await entry('4900','3200',500,period.to,'closing');await entry('3200','5000',10000,period.to,'closing');await entry('3200','6100',5000,period.to,'closing');
  const before=await beforeSnapshot(),initial=await json(draft(get()));expect(initial).toMatchObject({current:null,availability:{current:'undated_opening'}});
  const review=emptyFinancialReview();review.classes={'1100':'current_asset','1600':'non_current_asset','2700':'non_current_liability','3100':'equity','3200':'equity','3300':'equity','3301':'equity','4100':'operating_revenue','4900':'other_revenue','5000':'cost_of_sales','6100':'operating_expense'};review.framework={edition:'2015',eligible:'yes',earlyAdoption:false,endorsementReference:'Synthetic fixture only'};review.oci='applicable';review.ociReference='Synthetic fair value evidence';for(const n of FINANCIAL_NOTES)review.notes[n.id]={status:'reviewed',ar:'نص اصطناعي غير معتمد مهنيًا',en:'Synthetic disclosure, not professional approval',reference:'Synthetic fixture'};
  review.equityEntries={[owner]:{kind:'owner_contribution',reference:'Capital fixture'},[distribution]:{kind:'distribution',reference:'Distribution fixture'},[reserve]:{kind:'reserve_transfer',reference:'Reserve fixture'},[oci]:{kind:'oci',reference:'OCI fixture'}};
  role='owner';
  expect(await json(patch(review,0,{historical:{action:'record',basis:datedOpening('2025-01-01')}}))).toMatchObject({revision:1,updatedBy:'isolated-reviewer'});
  const result=await json(draft(get()));expect(result.current.position).toMatchObject({totalAssets:161500,totalLiabilities:5000,totalEquity:156500,balanced:true});expect(result.current.income).toMatchObject({grossProfit:30000,netIncome:25500,operationalReferenceGrossProfit:30500});
  expect(result.current.equity).toMatchObject({classificationPending:false,resultDifference:0,totals:{opening:115000,closing:156500,periodResult:25500,owner_contribution:15000,distribution:-3000,reserve_transfer:0,oci:4000,pendingClassification:0}});
  expect(result.current.otherComprehensiveIncome).toBe(4000);const analysis=financialEquityComparisons(result.current,result.comparison,true);expect(analysis.find(r=>r.key==='reserve_transfer')).toMatchObject({current:0});expect(analysis.find(r=>r.key==='reserve_transfer/3200')).toMatchObject({current:-2000});expect(analysis.find(r=>r.key==='reserve_transfer/3300')).toMatchObject({current:2000});expect(result.nonCashEntries.current.map((e:{id:string})=>e.id)).toEqual(expect.arrayContaining([reserve,oci]));expect(result.nonCashEntries.current).toHaveLength(3);expect(result.current.cash).toMatchObject({opening:115000,closing:152500,ledgerDifference:0,isReconciled:true});expect(result.current.reviewIssues).toEqual([]);
  expect(result.comparison).toBeNull();expect(result.reviews.comparison.revision).toBe(0);expect(result.accountingReview).toBe('required');expect(result.status).toBe('draft');
  const operational=await json(pl(get()));expect(operational.presentation.grossProfit).toBe(result.current.income.grossProfit);expect(operational.netIncome).toBe(25500);
  expect(await beforeSnapshot()).toEqual(before);const audits=await getTestDb().select().from(auditLog).where(eq(auditLog.agencyId,agencyId));expect(audits).toHaveLength(1);expect(audits[0].before).toMatchObject({revision:0});expect(audits[0].after).toMatchObject({revision:1});expect(await json(history(get()))).toMatchObject({history:[{userId:'isolated-reviewer'}]});
  await json(patch(review,0),409);expect(await getTestDb().select().from(financialReviews).where(eq(financialReviews.agencyId,agencyId))).toHaveLength(1);
 });
 it('excludes the 2027 opening and preserves the 2026 classification across documented restatement',async()=>{
  await account('1100','asset',50000,'current_asset');await account('3100','equity',50000);await account('4100','revenue');
  await entry('1100','4100',10000,'2026-12-15');
  const snapshot=await beforeSnapshot();
  expect(await json(draft(get()))).toMatchObject({current:null,availability:{current:'undated_opening'}});
  const review=emptyFinancialReview();review.classes={'1100':'current_asset','4100':'operating_revenue'};
  const record={historical:{action:'record',basis:datedOpening('2027-01-01')}};
  await json(patch(review,0,record),403);
  role='owner';await json(patch(review,0,{historical:{action:'record',basis:datedOpening('2026-12-20')}}),409);
  await json(patch(review,0,record));expect(await beforeSnapshot()).toEqual(snapshot);
  const archived=()=>history(new Request('http://localhost/api?'+new URLSearchParams({...period,revision:'1'})));
  const first=await json(archived());expect(first.historicalStatement.statement).toMatchObject({position:{totalAssets:10000},cash:{opening:0,closing:10000}});
  await getTestDb().update(chartOfAccounts).set({subType:'non_current_asset'}).where(eq(chartOfAccounts.id,agencyId+'1100'));
  const request=new Request('http://localhost/api?from=2027-01-01&to=2027-12-31&compareFrom=2026-01-01&compareTo=2026-12-31');
  const comparison=await json(draft(request));
  expect(comparison.comparison.position.assetGroups[0]).toMatchObject({key:'current_asset',total:10000});
  review.classes['1100']='non_current_asset';await json(patch(review,1),409);
  const restatement={historical:{action:'restate',basis:{...datedOpening('2027-01-01'),approvalReference:'Approved restatement reference'}}};
  const beforeRestatement=await beforeSnapshot();
  await json(patch(review,1,restatement));expect(await beforeSnapshot()).toEqual(beforeRestatement);
  await json(patch(review,1,restatement),409);
  const latest=await json(draft(request));expect(latest.comparison.position.assetGroups[1]).toMatchObject({key:'non_current_asset',total:10000});
  expect(await json(archived())).toEqual(first);
  const audit=await json(history(get()));expect(audit.history[0].metadata).toMatchObject({historicalAction:'restate',previousHistoricalRevision:1});
  expect(audit.history[0].after.historicalStatement).toBeUndefined();
  const tenant=agencyId;agencyId='r02-foreign-history-'+crypto.randomUUID();await getTestDb().insert(agencies).values({id:agencyId,nameAr:'Other test'});
  try{await json(archived(),404)}finally{await sql(`DELETE FROM agencies WHERE id='${agencyId}'`);agencyId=tenant}
 });
 it('distinguishes a real zero from an absent period and a partial maturity subtotal',async()=>{
  await account('1100','asset');await account('1150','asset',0,'current_asset');await account('4100','revenue');
  await entry('1100','4100',10000,'2026-12-15');await entry('4100','1100',10000,'2026-12-16');
  expect(await json(draft(get()))).toMatchObject({current:{position:{totalAssets:0},cash:{closing:0}},comparison:null});
  await entry('1150','4100',10000,'2026-12-17');
  const data=await json(draft(get()));
  const sheet=financialDraftComparisons(data,false).find(section=>section.key==='position')!;
  expect(sheet.rows.find(row=>row.key==='current_asset')).toMatchObject({label:'Current assets — classified portion only',current:null});
  expect(sheet.rows.find(row=>row.key==='asset_unclassified')).toMatchObject({current:10000});
 });
 it('records alternative transition routes and evidence for an open travel contract without financial approval',async()=>{
  const r=emptyFinancialReview();const next={from:'2027-01-01',to:'2027-12-31'};
  r.transition={method:'first_time',firstReportingFrom:next.from,comparativeFrom:'2026-01-01',endorsementReference:'Saudi decision fixture',
    methodEvidence:'Opening position and reconciliation fixture',comparisonTreatment:'Opening statement and reconciliations',openContractReference:'Open travel contract fixture',
    openContractTreatment:'Review service obligations and advances',reviewReference:'Decision pending independent review'};
  await json(patch(r,0),400);await json(patch(r,0,{period:next}));
  r.transition.method='edition_change';r.transition.comparisonTreatment='Prior edition comparative review';await json(patch(r,1,{period:next}));
  const result=await json(draft(new Request('http://localhost/api?'+new URLSearchParams(next))));
  expect(result.accountingReview).toBe('required');
  expect(result.reviews.current.review.transition).toMatchObject({method:'edition_change',comparativeFrom:'2026-01-01',openContractReference:'Open travel contract fixture'});
 });
 it('does not let incomplete comparative classifications hide a known current zero service cost',async()=>{
  for(const [code,type]of [['1100','asset'],['4100','revenue'],['5000','expense'],['6100','expense']])await account(code,type);
  await entry('5000','1100',100,'2025-12-31');await entry('1100','4100',100);await entry('6100','1100',50);
  const review=emptyFinancialReview();review.classes={'4100':'operating_revenue','5000':'cost_of_sales','6100':'operating_expense'};await json(patch(review));
  const data=await json(draft(get()));const cost=financialDraftComparisons(data,true).find(s=>s.key==='profit')!.rows.find(r=>r.key==='cost_of_sales');expect(cost).toMatchObject({current:0,comparative:null});
 });
 it('does not expose another agency review, chart account or transaction assignment',async()=>{
  await account('1100','asset');const id=agencyId;await json(patch());agencyId='r02-foreign-'+crypto.randomUUID();await getTestDb().insert(agencies).values({id:agencyId,nameAr:'Foreign fixture'});
  try{const h=await json(history(get()));expect(h.history).toEqual([]);const r=emptyFinancialReview();r.classes={'1100':'current_asset'};await json(patch(r),400);r.classes={};r.equityEntries.foreign={kind:'owner_contribution',reference:'invalid foreign'};await json(patch(r),400);expect(await getTestDb().select().from(financialReviews).where(eq(financialReviews.agencyId,agencyId))).toHaveLength(0)}finally{await sql(`DELETE FROM agencies WHERE id='${agencyId}'`);agencyId=id}
 });
 it.each(['viewer','booking_agent','agent','staff'])('rejects metadata writes and history for %s',async r=>{role=r;await json(patch(),403);await json(history(get()),403);expect(await getTestDb().select().from(financialReviews).where(eq(financialReviews.agencyId,agencyId))).toHaveLength(0)});
 it.each(['owner','admin','manager'])('allows the authorized %s role to save presentation metadata only',async r=>{role=r;const before=await beforeSnapshot();await json(patch());expect(await beforeSnapshot()).toEqual(before)});
 it('serializes simultaneous revision-zero edits rather than losing a review',async()=>{const rows=await Promise.all([patch(),patch()]);expect(rows.map(r=>r.status).sort()).toEqual([200,409]);expect(await getTestDb().select().from(auditLog).where(eq(auditLog.agencyId,agencyId))).toHaveLength(1)});
 it('records only one historical snapshot for simultaneous approvals',async()=>{
  role='owner';await account('1100','asset');await account('4100','revenue');await entry('1100','4100',10000);
  const action={historical:{action:'record',basis:datedOpening('2027-01-01')}};
  const responses=await Promise.all([patch(emptyFinancialReview(),0,action),patch(emptyFinancialReview(),0,action)]);
  expect(responses.map(response=>response.status).sort()).toEqual([200,409]);
  expect(await getTestDb().select().from(auditLog).where(eq(auditLog.agencyId,agencyId))).toHaveLength(1);
 });
 it('enforces row isolation for an unprivileged PostgreSQL role, including unbound reads',async()=>{
  await json(patch());const boot=readFileSync('src/instrumentation.ts','utf8');const hardening=boot.slice(boot.indexOf('DO $rls$'),boot.indexOf('$rls$`')+5).replace("AND c.column_name = 'agency_id'","AND c.column_name = 'agency_id' AND c.table_name = 'financial_statement_reviews'");await sql(hardening.replace("AND c.table_name NOT IN ('idempotency_keys', 'financial_statement_reviews')","AND c.table_name <> 'idempotency_keys'"));const name='r02_role_'+crypto.randomUUID().replaceAll('-','');
  const result=await sql(`BEGIN; CREATE ROLE ${name} NOLOGIN; GRANT USAGE ON SCHEMA public TO ${name}; GRANT SELECT ON financial_statement_reviews TO ${name}; SET LOCAL ROLE ${name}; SELECT count(*) AS n FROM financial_statement_reviews; SELECT set_config('app.current_agency_id','${agencyId}',true); SELECT count(*) AS n FROM financial_statement_reviews; SELECT set_config('app.current_agency_id','foreign-test-agency',true); SELECT count(*) AS n FROM financial_statement_reviews; ROLLBACK`);
  const batches=result as unknown as {rows:{n?:string}[]}[];expect(batches.filter(r=>r.rows[0]?.n!==undefined).map(r=>Number(r.rows[0].n))).toEqual([0,1,0]);
 });
 it('enforces subscription and report revocation on metadata writes',async()=>{await getTestDb().update(agencies).set({subscriptionStatus:'suspended'}).where(eq(agencies.id,agencyId));await json(patch(),403);await getTestDb().update(agencies).set({subscriptionStatus:'active'}).where(eq(agencies.id,agencyId));await getTestDb().insert(agencyFeatures).values({id:crypto.randomUUID(),agencyId,featureKey:'financial_reports',overrideType:'revoke',enabledBy:'fixture'});await json(patch(),403)});
 it('rejects invalid account types, missing disclosure evidence and caller-supplied tenant keys',async()=>{await account('1100','asset');const r=emptyFinancialReview();r.classes={'1100':'operating_revenue'};await json(patch(r),400);r.classes={};r.notes['1'].status='reviewed';await json(patch(r),400);await json(patch(emptyFinancialReview(),0,{agencyId:'foreign'}),400)});
 it('rolls back the metadata revision if its mandatory audit insert fails',async()=>{
  await json(patch());const trigger='r02_audit_'+crypto.randomUUID().replaceAll('-','');await sql(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.agency_id='${agencyId}' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END$$; CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
  try{await json(patch(emptyFinancialReview(),1),500);const rows=await getTestDb().select().from(financialReviews).where(eq(financialReviews.agencyId,agencyId));expect(rows[0].revision).toBe(1);expect(await getTestDb().select().from(auditLog).where(eq(auditLog.agencyId,agencyId))).toHaveLength(1)}finally{await sql(`DROP TRIGGER ${trigger} ON audit_log; DROP FUNCTION ${trigger}()`)}
 });
});
