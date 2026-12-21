import { beforeAll, afterAll, afterEach, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { reconcile } from './reconcile.mjs';

const url = process.env.TEST_DATABASE_URL ?? '';
const target = /^postgresql:\/\/(auditlimited|auditowner)@localhost:55419\/masarat1319_(limited|owner|candidate|fixed|reverse_limited|reverse_owner)\?host=%2Fworkspace%2Faudit1319%2Fsocket$/.exec(url);
if (!target || process.env.DATABASE_URL !== url) throw new Error('Requires a dedicated local phase 13.19 fixture database');
const mode = target[2];
const pool = new pg.Pool({ user: target[1], host: '/workspace/audit1319/socket', port: 55419,
  database: 'masarat1319_' + mode, max: 8 });
const query = async (text, values = []) => (await pool.query(text, values)).rows;
const day = new Date().toISOString().slice(0,10);
const A = 'demo-a', B = 'demo-b';
const log = { mode, day, scenarios: {}, runs: [] };
vi.mock('@neondatabase/serverless', () => ({ Pool: class {} }));
vi.mock('drizzle-orm/neon-serverless', () => ({ drizzle: () => drizzle(pool) }));
vi.mock('@/lib/api-auth', async (load) => ({ ...await load(),
  verifyAuth: async () => ({ uid: 'auditor', agencyId: 'demo-a', role: 'manager' }) }));
vi.mock('@/lib/zatca-einvoice', async (load) => ({ ...await load(), submitInvoiceToZatca: vi.fn() }));
let manual, credit, refund, runJob, periods;
beforeAll(async () => {
  const [info] = await query(`select current_user, current_database(), inet_server_addr() network,
    (select count(*) from agencies)::int agencies, (select count(*) from invoices)::int invoices,
    (select count(*) from pg_tables where schemaname='public' and rowsecurity)::int rls`);
  expect(info).toEqual({current_user:target[1],current_database:'masarat1319_'+mode,
    network:null,agencies:0,invoices:0,rls:53});
  log.database = info;
  manual = (await import('@/app/api/invoices/recognize-revenue/route')).POST;
  credit = (await import('@/app/api/invoices/credit-note/route')).POST;
  refund = (await import('@/app/api/refunds/process/route')).POST;
  runJob = (await import('@/lib/revenue-recognition')).recognizeDueRevenue;
  periods = await import('@/lib/period-lock');
  await query("insert into agencies(id,name_ar) values ('demo-a','A'), ('demo-b','B')");
});
afterAll(async () => {
  await pool.end();
  writeFileSync('/workspace/audit1319/logs/' + mode + '-evidence.json', JSON.stringify(log,null,2));
});
afterEach(() => vi.restoreAllMocks());
async function call(fn, data) {
  const r = await fn(new Request('http://localhost/', { method:'POST', body:JSON.stringify(data) }));
  return {status:r.status, body:await r.json()};
}
const recognize = (...invoiceIds) => call(manual, {invoiceIds});
const note = (id, subtotal = 3000, vat = 0) => call(credit, {originalInvoiceId:id,
  reason:'fixture', subtotalHalalas:subtotal, vatHalalas:vat, idempotencyKey:crypto.randomUUID()});
const giveBack = (id, amount = 3000, fee = 0) => call(refund, {originalInvoiceId:id,bookingId:id,
  reason:'fixture',refundAmountHalalas:amount,cancellationFeeHalalas:fee,idempotencyKey:crypto.randomUUID()});
async function entry(agency, id, doc, debit, credits, value = Object.values(credits).reduce((a,b)=>a+b,0)) {
  await query(`insert into journal_entries(id,agency_id,entry_number,date,source,source_id,
    total_debit_halalas,total_credit_halalas) values($1,$2,$1,$3,'invoice',$4,$5,$5)`,[id,agency,day,doc,value]);
  for (const [code,amount] of Object.entries({[debit]:-value,...credits})) {
    await query(`insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas)
      values($1,$2,$3,$4,$5,$6)`,[id+code,agency,id,code,Math.max(0,-amount),Math.max(0,amount)]);
  }
}
async function seed(id,{agency=A,mixed=false,vat=0,paid=false,missing=false,wrong=false,marked=false,
                        status='issued',date=day,agent=false}={}) {
  const total = (mixed ? 15000 : 10000) + vat;
  await query(`insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,paid_halalas)
      values($1,$2,$1,'package',$3,$4)`,[id,agency,total,paid?total:0]);
  await query(`insert into booking_lines(id,agency_id,booking_id,service_type,description,
    total_price_excl_vat_halalas,vat_rate_bps,revenue_model) values($1,$2,$1,'package','fixture',$3,$4,'principal')`,
    [id,agency,total-vat,vat?1500:0]);
  if (!missing) await entry(agency,'je-'+id,wrong?'unknown':id,'1120',mixed ?
    {'3201':5000,'4000':2000,'2000':8000} : agent ? {'4000':2000,'2000':8000} :
      {'3201':10000,...(vat?{'2200':vat}:{})});
  await query(`insert into invoices(id,agency_id,invoice_number,type,booking_id,issue_date,
    subtotal_halalas,vat_halalas,total_halalas,paid_halalas,status,deferred_until,
    revenue_recognized_at,journal_entry_id,is_e_invoice)
    values($1,$2,$1,'388',$1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id,agency,day,total-vat,vat,total,paid?total:0,paid?'paid':status,date,marked?day:null,
      missing?null:'je-'+id,vat>0]);
}
const snapshot = async (id, agency=A) => {
  const row = (await reconcile(pool,agency,day)).find(x => x.invoice===id);
  expect(row).toBeDefined();
  log.scenarios[id]=row;
  return row;
};
const success = response => expect(response.status,JSON.stringify(response.body)).toBe(200);

it('retries after a period is reopened and clears only its own failed attempt', async () => {
  await seed('retry');
  const [year,month]=day.split('-').map(Number);
  const retries=()=>query("select agency_id,status from idempotency_keys where id='job:recognize-revenue:retry'");
  await query("insert into accounting_periods(id,agency_id,period_year,period_month,is_locked) values ('retry-period',$1,$2,$3,true)",[A,year,month]);
  vi.spyOn(console,'error').mockImplementation(()=>{});
  const first=await runJob();
  expect(first.errors).toBe(1);
  expect(await retries()).toEqual([{agency_id:A,status:'failed'}]);
  expect((await snapshot('retry')).state).toBe('due');
  await query("update accounting_periods set is_locked=false where id='retry-period' and agency_id=$1",[A]);
  const second=await runJob();
  expect(second.invoiceIds).toEqual(['retry']);
  expect(await retries()).toEqual([]);
  expect((await snapshot('retry')).accounts['4100'].actual).toBe('10000');
  log.retry={errors:first.errors,recognized:second.recognized,pending:(await retries()).length};
  await query("delete from accounting_periods where id='retry-period' and agency_id=$1",[A]);
});

it('reconciles a mixed sale and recognizes only net principal once', async () => {
  await seed('mixed',{mixed:true});
  const results = await Promise.all([recognize('mixed'),recognize('mixed')]);
  results.forEach(success);
  expect(results.map(x=>x.body.recognized).sort()).toEqual([0,1]);
  expect((await snapshot('mixed')).accounts['4100'].actual).toBe('5000');
  success(await note('mixed'));
  const result = await snapshot('mixed');
  expect(result.reasons).toEqual([]);
  expect(result.accounts['4100'].actual).toBe('4000');
  expect(result.accounts['4000'].actual).toBe('1600');
  expect(result.accounts['2000'].actual).toBe('6400');
});

for (const [kind, action] of [['credit',note],['refund',giveBack]]) {
  for (const timing of ['before','after','concurrent']) {
    const id = kind + '-' + timing;
    it(id, async () => {
      await seed(id,{paid:kind==='refund'});
      if (timing==='before') success(await action(id));
      const posts = await Promise.all([recognize(id),recognize(id),...(timing==='concurrent'?[action(id)]:[])]);
      posts.forEach(success);
      if (timing==='after') success(await action(id));
      const result = await snapshot(id);
      expect(result.reasons).toEqual([]);
      expect(result.accounts['4100'].actual).toBe('7000');
      expect(result.accounts['3201'].actual).toBe('0');
    });
  }
}

it('clears every original account after three equal notes', async () => {
  await seed('thirds',{mixed:true});
  for (let i=0;i<3;i++) success(await note('thirds',5000));
  const row = await snapshot('thirds');
  expect(row.status).toBe('credit_noted');
  expect(row.accounts['2000'].difference).toBe('0');
  expect(row.accounts['4000'].difference).toBe('0');
  expect(row.accounts['3201'].difference).toBe('0');
  expect(row.state).toBe('offset');
});

it('checks VAT on both sides of recognition and rejects an incorrect note',async()=>{
  await seed('tax',{vat:1500});
  expect((await note('tax',2000,200)).status).toBe(422);
  success(await note('tax',2000,300));
  success(await recognize('tax'));
  success(await note('tax',2000,300));
  const row=await snapshot('tax');
  expect(row.accounts['2200'].actual).toBe('900');
  expect(row.accounts['4100'].actual).toBe('6000');
  expect(row.reasons).toEqual([]);
});

it('separates retained fees, refunded cash and VAT',async()=>{
  await seed('fee',{paid:true,vat:1500});
  success(await recognize('fee'));
  success(await giveBack('fee',4600,1150));
  const row=await snapshot('fee');
  expect(row.accounts['2200'].actual).toBe('900');
  expect(row.accounts['4100'].actual).toBe('5000');
  expect(row.reasons).toEqual([]);
  const [f]=await query("select sum(credit_halalas)::int fee from journal_lines where agency_id=$1 and account_code='4200'",[A]);
  expect(f.fee).toBe(1000);
  log.fee=f.fee;
});

it('does not release cancelled invoices after selection',async()=>{
  await seed('cancel-race');
  const check=periods.assertPeriodOpen;
  vi.spyOn(periods,'assertPeriodOpen').mockImplementationOnce(async(...args)=>{
    await query("update invoices set status='cancelled' where id='cancel-race' and agency_id=$1",[A]);
    return check(...args);
  });
  const r=await recognize('cancel-race');
  success(r);
  expect(r.body.recognized).toBe(0);
  expect((await snapshot('cancel-race')).accounts['4100'].actual).toBe('0');
});

it('rolls the whole manual selection back and leaves closed periods alone',async()=>{
  await seed('a-valid');
  await seed('z-invalid',{missing:true});
  expect((await recognize('a-valid','z-invalid')).status).toBe(409);
  expect((await snapshot('a-valid')).state).toBe('due');
  const [year,month]=day.split('-').map(Number);
  await query("insert into accounting_periods(id,agency_id,period_year,period_month,is_locked) values ('locked',$1,$2,$3,true)",[A,year,month]);
  try {
    expect((await recognize('a-valid')).status).toBe(422);
    expect((await snapshot('a-valid')).state).toBe('due');
  } finally { await query("delete from accounting_periods where id='locked' and agency_id=$1",[A]); }
  success(await recognize('a-valid'));
});

it('identifies historic mismatches without revising them or modifying another agency',async()=>{
  await seed('legacy',{marked:true});
  await entry(A,'leg','legacy','3201',{'4000':10000});
  await seed('short',{marked:true});
  await entry(A,'tiny','short','3201',{'4100':1000});
  await seed('no-mark');
  await entry(A,'repeated','no-mark','3201',{'4100':10000});
  await seed('no-release',{marked:true});
  await seed('bad-link',{wrong:true});
  await seed('agent',{agent:true});
  await seed('late',{status:'overdue'});
  await seed('foreign',{agency:B});
  await seed('duplicate',{marked:true});
  for(const i of [1,2]) await entry(A,'dup'+i,'duplicate','3201',{'4100':10000});
  const cases={'z-invalid':'missing_original',legacy:'legacy_4000',short:'release_residual',
    'no-mark':'missing_marker','no-release':'missing_release','bad-link':'original_link',
    agent:'no_deferred_credit',late:'excluded_with_balance',duplicate:'multiple_releases'};
  const checksum=()=>query(`select md5(string_agg(to_jsonb(i)::text,',' order by id)) docs,
    (select md5(string_agg(to_jsonb(l)::text,',' order by id)) from journal_lines l) lines,
    (select md5(string_agg(to_jsonb(j)::text,',' order by id)) from journal_entries j) entries from invoices i`);
  const before=await checksum();
  const report=await reconcile(pool,A,day);
  for(const [id,code] of Object.entries(cases)){
    const row=report.find(x=>x.invoice===id);
    expect(row.reasons).toContain(code);
    log.scenarios[id]=row;
  }
  expect(report.every(x=>x.agency===A && x.invoice!=='foreign')).toBe(true);
  expect((await reconcile(pool,B,day)).map(x=>x.invoice)).toEqual(['foreign']);
  expect(await checksum()).toEqual(before);
  log.readOnly=before[0];
  expect((await recognize('foreign')).body.recognized).toBe(0);
  expect((await snapshot('foreign',B)).state).toBe('due');
  for (const id of ['bad-link','no-mark','agent']) expect((await recognize(id)).status).toBe(409);
  for (const id of ['legacy','no-release','duplicate']) expect((await note(id)).status).toBe(409);
  log.shortReversalStatus=(await note('short',3000)).status;
  log.shortAfter=(await reconcile(pool,A,day)).find(row=>row.invoice==='short');
  expect(log.shortReversalStatus).toBe(409);
  expect(log.shortAfter).toEqual(log.scenarios.short);
  expect((await note('no-mark')).status).toBe(409);
});

it('rejects a refund against an incomplete release and rolls back balances', async()=>{
  await seed('short-refund',{paid:true,marked:true});
  await entry(A,'tiny-refund','short-refund','3201',{'4100':1000});
  const before=await snapshot('short-refund');
  log.shortRefundStatus=(await giveBack('short-refund',3000)).status;
  expect(log.shortRefundStatus).toBe(409);
  expect(await snapshot('short-refund')).toEqual(before);
  const [row]=await query(`select paid_halalas::int paid,credited_halalas::int credited,
    cancelled_halalas::int cancelled from invoices where id='short-refund'`);
  expect(row).toEqual({paid:10000,credited:0,cancelled:0});
});

it('accepts a net release after an earlier credit and closes the exact remaining principal', async()=>{
  await seed('across',{mixed:true});
  success(await note('across',5000));
  success(await recognize('across'));
  success(await note('across',5000));
  success(await note('across',5000));
  const row=await snapshot('across');
  expect(row.reasons).toEqual([]);
  for (const account of Object.values(row.accounts)) expect(account.actual).toBe('0');
});

it('applies cumulative rounding across a refund and a credit with different customer sides', async()=>{
  await seed('cross-kind',{mixed:true,paid:true});
  success(await giveBack('cross-kind',5000));
  success(await recognize('cross-kind'));
  success(await giveBack('cross-kind',5000));
  success(await note('cross-kind',5000));
  const row=await snapshot('cross-kind');
  expect(row.reasons).toEqual([]);
  for (const account of Object.values(row.accounts)) expect(account.actual).toBe('0');
});

it('reconciles tax after a retained fee followed by cancellation of the remainder', async()=>{
  await seed('fee-final',{paid:true,vat:1500});
  success(await giveBack('fee-final',4600,1150));
  success(await recognize('fee-final'));
  success(await giveBack('fee-final',5750));
  const row=await snapshot('fee-final');
  expect(row.reasons).toEqual([]);
  expect(row.accounts['2200'].actual).toBe('150');
  expect(row.accounts['4100'].actual).toBe('0');
});

it('measures repeated runs on 450 due invoices, including 200 persistent failures', async()=>{
  // Older business date keeps all other test cases out of this cross-agency job.
  const date='2020-02-01';
  const descending=mode==='owner' || mode==='fixed' || mode==='reverse_limited';
  log.order=descending?'valid-first':'invalid-first';
  await query(`insert into journal_entries(id,agency_id,entry_number,date,source,source_id,
      total_debit_halalas,total_credit_halalas)
      select 'sale-'||n,case when n%2=0 then 'demo-a' else 'demo-b' end,'sale-'||n,$1,'invoice',
        'batch-'||lpad(n::text,3,'0'),10000,10000 from generate_series(201,450) n`,[date]);
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,
     subtotal_halalas,total_halalas,deferred_until,journal_entry_id,created_at)
     select 'batch-'||lpad(n::text,3,'0'),case when n%2=0 then 'demo-a' else 'demo-b' end,
       'inv-'||n,'388','issued',$1,10000,10000,$1,case when n>200 then 'sale-'||n end,
       timestamp '2020-01-01' + (case when $2 then 451-n else n end)*interval '1 second'
     from generate_series(1,450) n order by case when $2 then -n else n end`,[date,descending]);
  await query(`insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas)
      select j.id||x.code,j.agency_id,j.id,x.code,x.dr,x.cr from journal_entries j
      cross join (values('1120',10000,0),('3201',0,10000)) x(code,dr,cr) where j.id like 'sale-%'`);
  const errors = vi.spyOn(console,'error').mockImplementation(()=>{});
  const paused=await runJob(new Date(date+'T12:00:00Z'),0);
  expect(paused.deferredByBudget).toBe(200);
  expect(paused.recognized+paused.errors).toBe(0);
  const start = Date.now();
  for (let cycle=1;cycle<=4;cycle++) {
    const result=await runJob(new Date(date+'T12:00:00Z'));
    const remaining=await query(`select agency_id, count(*) filter(where journal_entry_id is not null and
      revenue_recognized_at is null)::int pending, count(*) filter(where journal_entry_id is null and
      revenue_recognized_at is not null)::int invalid_marked from invoices where id like 'batch-%'
      group by agency_id order by agency_id`);
    log.runs.push({cycle,recognized:result.recognized,errors:result.errors,remaining});
    expect(remaining.every(row=>row.invalid_marked===0)).toBe(true);
    expect(result.recognized+result.errors+result.skipped).toBe(200);
  }
  log.elapsedMs=Date.now()-start;
  log.sample=errors.mock.calls.at(-1)?.[0];
  const result=(await Promise.all([A,B].map(id=>reconcile(pool,id,date)))).flat().filter(r=>r.invoice.startsWith('batch-'));
  expect(result.length).toBe(450);
  log.batch=Object.fromEntries(['recognized','due','review'].map(s=>[s,result.filter(row=>row.state===s).length]));
  expect(log.batch.review).toBe(200);
  expect(log.batch.recognized).toBe(log.runs.reduce((v,r)=>v+r.recognized,0));
  expect(log.batch.due).toBe(0);
  expect(log.batch.recognized).toBe(250);
  expect(log.runs.map(r=>r.recognized)).toEqual(descending ? [200,50,0,0] : [0,200,50,0]);
  const [validation]=await query(`select count(*)::int entries, count(distinct source_id)::int docs,
    sum(total_credit_halalas)::int total from journal_entries where source_id like 'batch-%'
    and id not like 'sale-%'`);
  expect(validation).toEqual({entries:250,docs:250,total:2500000});
  log.validation=validation;
  writeFileSync('/workspace/audit1319/logs/'+mode+'-batch.json',JSON.stringify(result,null,2));
},240000);
