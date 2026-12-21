import { beforeAll, afterAll, afterEach, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';

const url = process.env.TEST_DATABASE_URL ?? '';
const match = /^postgresql:\/\/(auditlimited|auditowner)@localhost:55420\/masarat1320_([a-z0-9_]+)\?host=%2Fworkspace%2Faudit1320%2Fsocket$/.exec(url);
if (!match || url !== process.env.DATABASE_URL) throw Error('Dedicated local test cluster required');
const [,role,mode] = match;
const pool = new pg.Pool({ user: role, host:'/workspace/audit1320/socket', port:55420,
  database:'masarat1320_'+mode, max:10 });
const query = async (text,values=[]) => (await pool.query(text,values)).rows;
const day = new Date().toISOString().slice(0,10);
const report = { mode, role, day };
vi.mock('@neondatabase/serverless', () => ({Pool: class {}}));
vi.mock('drizzle-orm/neon-serverless', () => ({drizzle: () => drizzle(pool)}));
vi.mock('@/lib/api-auth', async load => ({...await load(),
  verifyAuth: async () => ({ uid:'synthetic', agencyId:'aa', role:'owner' })}));
vi.mock('@/lib/zatca-einvoice', async load => ({...await load(),submitInvoiceToZatca:vi.fn(async()=>({status:'skipped'}))}));
let job,manual,note,refund,payment;
beforeAll(async () => {
  const [info] = await query(`select current_user, inet_server_addr() network, current_setting('listen_addresses') as tcp,
    (select count(*)::int from pg_tables where schemaname='public' and rowsecurity) as rls,
    (select count(*)::int from agencies) as agencies,
    (select count(*)::int from pg_trigger where tgenabled='O' and tgname in
    ('enforce_invoice_immutability','enforce_payment_immutability','enforce_journal_immutability')) as guards`);
  expect(info).toEqual({current_user:role,network:null,tcp:'',rls:53,agencies:0,guards:3});
  report.database=info;
  await query("insert into agencies(id,name_ar) values ('aa','A'),('bb','B')");
  job=(await import('@/lib/revenue-recognition')).recognizeDueRevenue;
  manual=(await import('@/app/api/invoices/recognize-revenue/route')).POST;
  note=(await import('@/app/api/invoices/credit-note/route')).POST;
  refund=(await import('@/app/api/refunds/process/route')).POST;
  payment=(await import('@/app/api/payments/record/route')).POST;
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs()});
afterAll(async()=>{
  await pool.end();
  writeFileSync('/workspace/audit1320/logs/'+mode+'.json',JSON.stringify(report,null,2));
});
const req=async(fn,body)=>{
  const r=await fn(new Request('http://localhost/',{method:'POST',body:JSON.stringify(body)}));
  return {status:r.status,body:await r.json()};
};
const post=id=>req(manual,{invoiceIds:[id]});
const credit=(id,amount,key=crypto.randomUUID())=>req(note,{originalInvoiceId:id,reason:'fixture',
  subtotalHalalas:amount,vatHalalas:0,idempotencyKey:key});
const back=(id,amount,key=crypto.randomUUID())=>req(refund,{originalInvoiceId:id,bookingId:id,
  refundAmountHalalas:amount,cancellationFeeHalalas:0,reason:'fixture',idempotencyKey:key});
const pay=(id,amount)=>req(payment,{invoiceId:id,bookingId:id,amountHalalas:amount,
  paymentMethod:'bank_transfer',idempotencyKey:crypto.randomUUID()});
async function seed(id,{created=new Date(),paid=0,principal=10000,status=paid?'partial':'issued',agency='aa',missing=false,marker=false,wrong=false}={}){
  await query(`insert into bookings(id,agency_id,booking_number,service_type,total_price_halalas,paid_halalas)
    values ($1,$2,$1,'package',10000,$3)`,[id,agency,paid]);
  if(!missing) {
    await query(`insert into journal_entries(id,agency_id,entry_number,date,source,source_id,total_debit_halalas,total_credit_halalas)
      values ('je-'||$1,$2,$1,$3,'invoice',$1,$4,$4)`,[id,agency,day,wrong?11000:10000]);
    for(const [code,value] of [['1120',wrong?-11000:-10000],['3201',principal],['4000',wrong?0:10000-principal]]) {
      if(value) await query(`insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas)
        values($1||$3,$2,'je-'||$1,$3,$4,$5)`,[id,agency,code,Math.max(0,-value),Math.max(0,value)]);
    }
  }
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,booking_id,issue_date,subtotal_halalas,
    total_halalas,paid_halalas,deferred_until,journal_entry_id,revenue_recognized_at,created_at)
    values($1,$2,$1,'388',$3,$1,$4,10000,10000,$5,$4,$6,$7,$8)`,[id,agency,status,day,paid,missing?null:'je-'+id,marker?day:null,created]);
}
async function batch(n,invalid){
  await query(`insert into journal_entries(id,agency_id,entry_number,date,source,source_id,total_debit_halalas,total_credit_halalas)
    select 'sale-'||i,case when i%2=0 then 'aa' else 'bb' end,'sale-'||i,'2020-01-01','invoice','b-'||i,10000,10000 from generate_series($1::int,$2::int) i`,[invalid+1,n]);
  await query(`insert into invoices(id,agency_id,invoice_number,type,status,issue_date,subtotal_halalas,total_halalas,
    deferred_until,journal_entry_id,created_at)
    select 'b-'||i,case when i%2=0 then 'aa' else 'bb' end,'b-'||i,'388','issued','2020-01-01',10000,10000,
      '2020-01-01',case when i>$2 then 'sale-'||i end,timestamp '2019-01-01'+i*interval '1 second'
    from generate_series(1,$1::int) i`,[n,invalid]);
  await query(`insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas)
    select j.id||x.code,j.agency_id,j.id,x.code,x.dr,x.cr from journal_entries j
    cross join (values('1120',10000,0),('3201',0,10000)) x(code,dr,cr)`);
}
async function tally(){
  return query(`with docs as (select i.agency_id,i.id,i.journal_entry_id is null bad,
    i.revenue_recognized_at is not null marked,count(distinct j.id) postings,
    coalesce(sum(l.credit_halalas) filter(where account_code='4100'),0) rev,
    coalesce(sum(l.debit_halalas) filter(where account_code='3201'),0) released
    from invoices i left join journal_entries j on j.agency_id=i.agency_id and j.source_id=i.id and j.is_posted
    and j.id is distinct from i.journal_entry_id left join journal_lines l on l.entry_id=j.id and l.agency_id=j.agency_id
    group by i.id)
    select agency_id,count(*)::int invoices,sum(postings)::int postings,sum(rev)::int revenue,
      count(*) filter(where case when bad then marked or postings<>0 else not marked or postings<>1 or rev<>10000 or released<>rev end)::int discrepancies
    from docs group by agency_id order by agency_id`);
}
const asOf = new Date('2020-01-01T12:00:00Z');
const stress=mode.match(/stress(1000|5000)$/);
if(stress) it('drains the healthy backlog in bounded pages across two agencies',async()=>{
  const n=Number(stress[1]), invalid=n/4;
  await batch(n,invalid);
  const runs=report.runs=[];
  let recognized=0;
  const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
  for(let cycle=1;cycle<=n/100 && recognized<n-invalid;cycle++){
    const start=performance.now();
    const {invoiceIds,...result}=await job(asOf);
    runs.push({cycle,...result,ms:Math.round(performance.now()-start)});
    expect(result.recognized+result.errors+result.skipped).toBeLessThanOrEqual(200);
    expect(invoiceIds.length).toBe(result.recognized);
    recognized+=result.recognized;
  }
  const ms=runs.map(r=>r.ms).sort((a,b)=>a-b);
  report.percentiles=[50,95,99].map(p=>ms[Math.ceil(ms.length*p/100)-1]);
  report.summary=await tally();
  expect(errors.mock.calls.every(([s])=>JSON.parse(s).event==='revenue_recognition_failed')).toBe(true);
  expect(report.summary).toHaveLength(2);
  for(const row of report.summary) expect(row).toMatchObject({invoices:n/2,postings:(n-invalid)/2,
    revenue:10000*(n-invalid)/2,discrepancies:0});
});
if(mode.endsWith('cases')){
  it('accepts a final credit after the entire 3201 was offset before recognition',async()=>{
    await seed('offset',{principal:1});
    expect((await credit('offset',6000)).status).toBe(200);
    expect((await post('offset')).body.recognized).toBe(0);
    const result=await credit('offset',4000);
    report.offset=result.status;
    expect(result.status).toBe(200);
    expect(await query("select count(*)::int n from journal_entries where source_id='offset'")).toEqual([{n:1}]);
  });
  it('blocks a balanced journal exceeding original gross on recognition and reversal',async()=>{
    await seed('wrong',{wrong:true,principal:11000});
    const statuses=[(await post('wrong')).status,(await credit('wrong',1000)).status];
    report.wrong=statuses;
    expect(statuses).toEqual([409,409]);
    expect(await query("select revenue_recognized_at, credited_halalas from invoices where id='wrong'"))
      .toEqual([{revenue_recognized_at:null,credited_halalas:'0'}]);
  });
  it('does not replay a different refund amount under the same key',async()=>{
    await seed('reuse',{paid:8000});
    const paid=await back('reuse',1000,'same');
    expect(paid.status).toBe(200);
    expect(await back('reuse',1000,'same')).toEqual(paid);
    const changed=await back('reuse',2000,'same');
    report.changed=changed.status;
    expect(changed.status).toBe(409);
    expect(await query("select count(*)::int n from payments where invoice_id='reuse'")).toEqual([{n:1}]);
  });
  it('recognizes a delivered overdue sale with the same safeguards as issued sales',async()=>{
    await seed('late',{status:'overdue'});
    const result=await post('late');
    report.late=result.body.recognized;
    expect(result.body.recognized).toBe(1);
    expect((await post('late')).body.recognized).toBe(0);
    expect((await credit('late',1000)).status).toBe(200);
  });
  it('keeps missing or multi-part releases blocked on both routes',async()=>{
    for(const id of ['missing','partial-history','split']){
      await seed(id,{paid:8000,marker:true});
      const count=id==='missing'?0:id==='split'?2:1;
      for(let i=0;i<count;i++){
        const k=id+'-'+i;
        await query(`insert into journal_entries(id,agency_id,entry_number,date,source,source_id,total_debit_halalas,total_credit_halalas)
          values ($1,'aa',$1,$2,'invoice',$3,5000,5000)`,[k,day,id]);
        await query(`insert into journal_lines(id,agency_id,entry_id,account_code,debit_halalas,credit_halalas)
          values ($1||'d','aa',$1,'3201',5000,0),($1||'c','aa',$1,'4100',0,5000)`,[k]);
      }
      expect((await credit(id,1000)).status).toBe(409);
      expect((await back(id,1000)).status).toBe(409);
    }
  });
  it('keeps an unrelated agency untouched',async()=>{
    await seed('foreign',{agency:'bb',paid:6000});
    expect((await post('foreign')).body.recognized).toBe(0);
    expect((await credit('foreign',1000)).status).toBe(404);
    expect((await back('foreign',1000)).status).toBe(404);
    expect((await pay('foreign',1000)).status).toBe(404);
    expect(await query("select count(*)::int n from journal_entries where agency_id='bb'")).toEqual([{n:1}]);
  });
}
if(mode.endsWith('retry')){
  it('reports failed priority writes and advances before recovery',async()=>{
    await batch(450,200);
    const errors=vi.spyOn(console,'error').mockImplementation(()=>{});
    // A local transport fault affects only retry INSERTs, never postings or SELECTs.
    const connect=pool.connect.bind(pool);
    let fault=true;
    const patched=new WeakSet();
    const hook=vi.spyOn(pool,'connect').mockImplementation(async (...args)=>{
      if(typeof args[0]==='function') return connect(...args);
      const c=await connect();
      if(!patched.has(c)){
        patched.add(c);
        const next=c.query.bind(c);
        c.query=(q,...rest)=>{
          if(fault && /insert into "idempotency_keys"/i.test(q.text??q)) throw Error('synthetic retry write failure');
          return next(q,...rest);
        };
      }
      return c;
    });
    const runs=report.runs=[];
    for(let i=0;i<5;i++){
      fault=i<2;
      const {invoiceIds,...result}=await job(asOf);
      runs.push(result);
    }
    hook.mockRestore();
    report.errors=errors.mock.calls.filter(([s])=>s.includes('recognition_retry_not_saved')).length;
    report.summary=await tally();
    expect(report.errors).toBe(200);
    expect(runs[0].retryFallbackSaved).toBe(200);
    expect(runs.map(r=>r.recognized)).toEqual([0,200,50,0,0]);
    expect(runs.map(r=>r.retrySaveErrors??0)).toEqual([200,0,0,0,0]);
    expect(report.summary.every(r=>!r.discrepancies)).toBe(true);
  });
}
if(mode.endsWith('lifecycle')){
  it('removes an earlier failure on manual recovery and honors expiration in ordering',async()=>{
    await seed('manual');
    await query(`insert into idempotency_keys(id,agency_id,status,created_at,expires_at) values
      ('job:recognize-revenue:manual','aa','failed',now(),now()+interval '1 day'),
      ('other','bb','failed',now(),now()+interval '1 day')`);
    expect((await post('manual')).body.recognized).toBe(1);
    expect(await query("select id from idempotency_keys order by id")).toEqual([{id:'other'}]);
    await seed('first',{created:new Date(Date.now()-4*86400000)});
    await seed('second',{created:new Date(Date.now()-3*86400000)});
    await query(`insert into idempotency_keys(id,agency_id,status,created_at,expires_at) values
       ('job:recognize-revenue:first','aa','failed',now()-interval '2 days',now()-interval '1 hour')`);
    const results=await job();
    expect(results.invoiceIds).toEqual(['first','second']);
    expect(await query("select id from idempotency_keys order by id")).toEqual([{id:'other'}]);
  });
  it('distinguishes retry conflicts from ordinary data failures in both HTTP jobs',async()=>{
    const direct=(await import('@/app/api/jobs/recognize-revenue/route')).GET;
    const shared=(await import('@/app/api/jobs/reconcile-pending-tickets/route')).GET;
    const token=crypto.randomUUID();
    vi.stubEnv('CRON_SECRET',token);
    await seed('blocked',{missing:true});
    await query("insert into idempotency_keys(id,agency_id,status) values ('job:recognize-revenue:blocked','bb','complete')");
    const request=()=>new Request('http://localhost/',{headers:{authorization:'Bearer '+token}});
    const a=await direct(request()), b=await shared(request());
    report.cron=[a.status,b.status];
    expect(report.cron).toEqual([503,503]);
    expect((await a.json()).retrySaveErrors).toBe(1);
    expect((await b.json()).revenueRecognition.retrySaveErrors).toBe(1);
    expect(await query("select agency_id,status from idempotency_keys where id='job:recognize-revenue:blocked'"))
      .toEqual([{agency_id:'bb',status:'complete'}]);
  });
}
if(mode.endsWith('race')){
  it('serializes 100 races each with independent keys, retries and simultaneous claims',async()=>{
    const start=performance.now();
    report.count=0;
    for(let i=0;i<100;i++){
      const id='race-'+i;
      await seed(id,{paid:5000});
      const key='cash-'+id;
      const results=await Promise.all([post(id),post(id),credit(id,1000),back(id,1000,key),back(id,1000,key),pay(id,1000)]);
      expect(results.map(r=>r.status),JSON.stringify(results)).toEqual([200,200,200,200,200,200]);
      expect(results[0].body.recognized+results[1].body.recognized).toBe(1);
      expect(results[3].body).toEqual(results[4].body);
      const [check]=await query(`select paid_halalas::int paid,credited_halalas::int credited,cancelled_halalas::int cancelled,
        (select count(*)::int from invoices where original_invoice_id=$1) notes,
        (select count(*)::int from payments where invoice_id=$1) payments,
        (select sum(l.credit_halalas-l.debit_halalas)::int from journal_lines l join journal_entries j on j.id=l.entry_id
         where l.account_code='4100' and (j.source_id=$1 or j.source_id in(select id from invoices where original_invoice_id=$1))) revenue
        from invoices where id=$1`,[id]);
      expect(check).toEqual({paid:5000,credited:2000,cancelled:2000,notes:2,payments:2,revenue:8000});
      report.count++;
    }
    report.ms=Math.round(performance.now()-start);
    expect(await query(`select entry_id from journal_lines group by entry_id having sum(debit_halalas)<>sum(credit_halalas)`)).toEqual([]);
  });
}
if(mode.endsWith('statements')){
  it('ties a deferred taxed package to collection, refund, credit and five statements',async()=>{
    const {db}=await import('@/lib/db');
    const {agencies,customers,suppliers,bookings,bookingLines,bankAccounts}=await import('@/lib/schema');
    const {eq}=await import('drizzle-orm');
    const issue=(await import('@/app/api/invoices/create/route')).POST;
    const trial=(await import('@/app/api/accounting/trial-balance/route')).GET;
    const sheet=(await import('@/app/api/reports/balance-sheet/route')).GET;
    const profit=(await import('@/app/api/reports/pl/route')).GET;
    const flow=(await import('@/app/api/reports/cash-flow/route')).GET;
    const vat=(await import('@/app/api/reports/vat-return/route')).GET;
    const agencyId='aa',bookingId='package',supplierId='vendor',customerId='buyer';
    await db.update(agencies).set({isVatRegistered:true}).where(eq(agencies.id,agencyId));
    await db.insert(customers).values({id:customerId,agencyId,nameAr:'Buyer'});
    await db.insert(suppliers).values({id:supplierId,agencyId,nameAr:'Vendor'});
    await db.insert(bankAccounts).values({id:'bank',agencyId,type:'bank',nameAr:'Bank'});
    await db.insert(bookings).values({id:bookingId,agencyId,customerId,bookingNumber:'P1',serviceType:'package',
      totalPriceHalalas:23000,costPriceHalalas:10000,details:{travelDate:day}});
    await db.insert(bookingLines).values({id:'service',agencyId,bookingId,supplierId,serviceType:'package',
      description:'Package',revenueModel:'principal',vatCategory:'S',vatRateBps:1500,vatHalalas:3000,
      unitPriceExclVatHalalas:20000,totalPriceExclVatHalalas:20000,unitCostHalalas:10000,totalCostHalalas:10000});
    const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
    vi.useFakeTimers({toFake:['Date']});
    try{
      vi.setSystemTime(new Date(yesterday+'T12:00:00Z'));
      const sale=await req(issue,{bookingId,idempotencyKey:crypto.randomUUID()});
      expect(sale.status,JSON.stringify(sale.body)).toBe(200);
      const id=sale.body.invoiceId;
      expect((await post(id)).body.recognized).toBe(0);
      const receive=await req(payment,{bookingId,invoiceId:id,paymentMethod:'bank_transfer',
        amountHalalas:23000,idempotencyKey:crypto.randomUUID()});
      expect(receive.status,JSON.stringify(receive.body)).toBe(200);
      const ret=await req(refund,{bookingId,originalInvoiceId:id,refundAmountHalalas:5750,
        cancellationFeeHalalas:0,reason:'fixture',idempotencyKey:crypto.randomUUID()});
      expect(ret.status,JSON.stringify(ret.body)).toBe(200);
      vi.setSystemTime(new Date(day+'T12:00:00Z'));
      expect((await post(id)).body.recognized).toBe(1);
      const adj=await req(note,{originalInvoiceId:id,subtotalHalalas:5000,vatHalalas:750,
        reason:'fixture',idempotencyKey:crypto.randomUUID()});
      expect(adj.status,JSON.stringify(adj.body)).toBe(200);
      const gl=await query(`select account_code code,sum(credit_halalas-debit_halalas)::int net from journal_lines
        where agency_id='aa' group by account_code order by account_code`);
      report.gl=Object.fromEntries(gl.map(r=>[r.code,r.net]));
      expect(report.gl).toEqual({'1110':-17250,'1120':0,'2000':5000,'2200':1500,'2300':5750,
        '3201':0,'4100':10000,'5000':-5000});
      [report.balances]=await query(`select (select current_balance_halalas::int from bank_accounts where id='bank') bank,
        (select balance_halalas::int from suppliers where id='vendor') supplier,
        (select sum(amount_halalas)::int from payments where agency_id='aa') payments`);
      expect(report.balances).toEqual({bank:17250,supplier:5000,payments:17250});
      for(const [key,fn] of Object.entries({trial,sheet,profit,flow,vat})){
        const r=await fn(new Request('http://localhost/api?from='+yesterday+'&to='+day+'&asOf='+day));
        report[key]=await r.json();
        expect(r.status,JSON.stringify(report[key])).toBe(200);
      }
      expect(report.trial.isBalanced).toBe(true);
      expect(report.sheet).toMatchObject({totalAssets:17250,totalLiabilities:12250,totalEquity:5000,balanced:true});
      expect(report.profit).toMatchObject({totalRevenue:10000,totalExpenses:5000,netIncome:5000});
      expect(report.flow).toMatchObject({netCashChange:17250,cashAndBankChange:17250,isReconciled:true});
      expect(report.vat).toMatchObject({summary:{standardRatedSales:10000,unclassifiedCount:0,unclassifiedSales:0,outputVat:1500,netVatDue:1500},
        reconciliation:{reconciled:true}});
    }finally{vi.useRealTimers()}
  });
}

if(mode.endsWith('cleanup')){
  it('isolates a cleanup failure, rolls the failed claim back and resumes exactly once',async()=>{
    await seed('retry');
    await seed('fresh');
    await query(`insert into idempotency_keys(id,agency_id,status,created_at,expires_at) values
      ('job:recognize-revenue:retry','aa','failed',now(),now()+interval '1 day')`);
    const connect=pool.connect.bind(pool);
    let fault=true;
    const patched=new WeakSet();
    const hook=vi.spyOn(pool,'connect').mockImplementation(async (...args)=>{
      if(typeof args[0]==='function') return connect(...args);
      const c=await connect();
      if(!patched.has(c)){
        patched.add(c);
        const next=c.query.bind(c);
        c.query=(q,...rest)=>{
          if(fault && /delete from "idempotency_keys"/i.test(q.text??q)) throw Error('synthetic cleanup failure');
          return next(q,...rest);
        };
      }
      return c;
    });
    const first=await job();
    fault=false;
    hook.mockRestore();
    report.first=first;
    expect(first).toMatchObject({recognized:1,errors:1,invoiceIds:['fresh']});
    expect(await query("select revenue_recognized_at from invoices where id='retry'")).toEqual([{revenue_recognized_at:null}]);
    expect(await query("select id from idempotency_keys")).toEqual([{id:'job:recognize-revenue:retry'}]);
    report.second=await job();
    expect(report.second).toMatchObject({recognized:1,errors:0,invoiceIds:['retry']});
    expect(await query("select id from idempotency_keys")).toEqual([]);
    expect((await job()).recognized).toBe(0);
    report.summary=await tally();
    expect(report.summary).toEqual([{agency_id:'aa',invoices:2,postings:2,revenue:20000,discrepancies:0}]);
  });
}
if(mode.startsWith('limited') && mode.endsWith('scope')){
  it('reads only the current agency from within each reporting transaction',async()=>{
    await seed('A');
    await seed('B',{agency:'bb'});
    const {readForAgency}=await import('@/lib/db-context');
    const {invoices,journalEntries}=await import('@/lib/schema');
    report.reads=[];
    for(const agency of ['aa','bb','aa']){
      const observed=await readForAgency(agency,async tx=>({
        invoices:await tx.select({id:invoices.id}).from(invoices),
        entries:await tx.select({id:journalEntries.id}).from(journalEntries)
      }));
      report.reads.push({agency,observed});
      const id=agency==='aa'?'A':'B';
      expect(observed).toEqual({invoices:[{id}],entries:[{id:'je-'+id}]});
    }
  });
}
if(mode.endsWith('matrix')){
  it('repeats a concurrent month close, rejects writes, then reopens and races both claimants',async()=>{
    const [year,month]=day.split('-').map(Number);
    await query("insert into accounting_periods(id,agency_id,period_year,period_month,is_locked) values ('month','aa',$1,$2,false)",[year,month]);
    const flip=async(client,locked)=>{
      await client.query("select pg_advisory_xact_lock(hashtext('aa'),0)");
      await client.query("update accounting_periods set is_locked=$1 where id='month'",[locked]);
    };
    const toggle=async(locked,whileChanging)=>{
      const c=await pool.connect();
      try{
        await c.query('begin');
        await flip(c,locked);
        const concurrent=whileChanging?.();
        if(concurrent) await new Promise(done=>setTimeout(done,4));
        await c.query('commit');
        return await concurrent;
      }catch(err){await c.query('rollback');throw err}
      finally{c.release()}
    };
    const logs=vi.spyOn(console,'error').mockImplementation(()=>{});
    report.rounds=0;
    for(let i=0;i<100;i++){
      const id='close-'+i;
      await seed(id,{paid:5000});
      const k='refund-'+id;
      const operations=()=>Promise.all([post(id),job(),credit(id,1000),back(id,1000,k),pay(id,1000)]);
      const closed=await toggle(true,operations);
      expect(closed.map(r=>r.status??r.errors)).toEqual([422,1,422,422,422]);
      expect(await query("select paid_halalas::int paid,credited_halalas::int credited,revenue_recognized_at mark from invoices where id=$1",[id]))
        .toEqual([{paid:5000,credited:0,mark:null}]);
      await toggle(false);
      const open=await operations();
      expect(open.map(r=>r.status??r.errors),JSON.stringify(open)).toEqual([200,0,200,200,200]);
      expect(open[0].body.recognized+open[1].recognized).toBe(1);
      expect(await query("select count(*)::int n from idempotency_keys where id like 'job:recognize-revenue:%'")).toEqual([{n:0}]);
      report.rounds++;
    }
    report.lockedFailures=logs.mock.calls.filter(([s])=>s.includes('revenue_recognition_failed')).length;
    expect(report.lockedFailures).toBe(100);
    [report.totals]=await query(`select (select count(*)::int from invoices where type='381') notes,
      (select count(*)::int from payments) payments,
      (select sum(credit_halalas-debit_halalas)::int from journal_lines where account_code='4100') revenue,
      (select count(*)::int from invoices where revenue_recognized_at is not null and paid_halalas=5000 and credited_halalas=2000) valid`);
    expect(report.totals).toEqual({notes:200,payments:200,revenue:800000,valid:100});
    expect(await query('select entry_id from journal_lines group by entry_id having sum(debit_halalas)<>sum(credit_halalas)')).toEqual([]);
  });
}
if(mode.endsWith('budget')){
  it('defers an expired page and drains the backlog via both HTTP job handlers',async()=>{
    await batch(401,0);
    report.expired=await job(new Date(),Date.now()-1);
    expect(report.expired).toMatchObject({deferredByBudget:200,recognized:0,errors:0,skipped:0});
    const direct=(await import('@/app/api/jobs/recognize-revenue/route')).GET;
    const shared=(await import('@/app/api/jobs/reconcile-pending-tickets/route')).GET;
    const token=crypto.randomUUID();
    vi.stubEnv('CRON_SECRET',token);
    report.routes=[];
    for(const handler of [shared,direct,shared]){
      const start=performance.now();
      const r=await handler(new Request('http://localhost/',{headers:{authorization:'Bearer '+token}}));
      const data=await r.json();
      expect(r.status).toBe(200);
      const {recognized,errors}=data.revenueRecognition??data;
      report.routes.push({ms:Math.round(performance.now()-start),recognized,errors});
      expect(errors).toBe(0);
    }
    expect(report.routes.map(r=>r.recognized)).toEqual([200,200,1]);
    expect(report.routes.every(r=>r.ms<60000)).toBe(true);
    report.summary=await tally();
    expect(report.summary.every(r=>!r.discrepancies)).toBe(true);
  });
}
if(mode.endsWith('contracts')){
  it('rejects keyless, unverified legacy, and altered refunds without a financial write',async()=>{
    await seed('compat',{paid:8000});
    await query(`insert into idempotency_keys(id,agency_id,status,result,expires_at) values
      ('aa_processRefund_old','aa','complete','{"creditNoteId":"historical"}',now()+interval '1 hour')`);
    const body={originalInvoiceId:'compat',bookingId:'compat',refundAmountHalalas:1000,
        cancellationFeeHalalas:0,reason:'fixture'};
    report.contract=[(await req(refund,body)).status,(await back('compat',1000,'old')).status];
    expect(report.contract).toEqual([400,409]);
    expect(await query('select id from payments')).toEqual([]);
    expect((await back('compat',1000,'new')).status).toBe(200);
    const changed=await req(refund,{...body,idempotencyKey:'new',reason:'new terms'});
    expect(changed.status).toBe(409);
    expect(await query('select amount_halalas::int amount from payments')).toEqual([{amount:-1000}]);
  });
  it('ties alternating refunds, retained fees and linked credits to their original tax classes',async()=>{
    const {buildRefundDocument,linkedCreditItems}=await import('@/lib/refund-document');
    const lines=[['S',20000,3000],['O',10000,0],['E',3000,0],['Z',4000,0]].map(([category,net,tax])=>({
      description:category,quantity:1,unitPriceHalalas:net,vatHalalas:tax,totalHalalas:net+tax,vatCategory:category}));
    report.items=[];
    for(const originalItems of [lines,[...lines].reverse()]){
      const history={cancelled:0,reversed:new Map([['2200',0]])};
      const sums={S:[0,0],Z:[0,0],E:[0,0],O:[0,0]};
      for(let step=0;step<4;step++){
        const common={history,originalTotalHalalas:40000,originalVatHalalas:3000,cancelledTotalHalalas:10000};
        const items=step%2===0 ? buildRefundDocument({...common,originalItems,isEInvoice:true,
          cancellationFeeHalalas:1150,vatRateBps:1500}).items :
          linkedCreditItems({...common,cancelledOriginalVatHalalas:750},originalItems);
        for(const item of items){
          sums[item.vatCategory][0]+=item.unitPriceHalalas;
          sums[item.vatCategory][1]+=item.vatHalalas;
        }
        history.cancelled+=10000;
        history.reversed.set('2200',(step+1)*750);
      }
      report.items.push(sums);
      expect(sums).toEqual({S:[18000,2700],O:[10000,0],E:[3000,0],Z:[4000,0]});
    }
  });
}

// Reuse this isolated transport and the same accounting fixtures in later regressions.
export { mode, pool, query, report, job, batch, tally, asOf, seed, back, credit, post, day, req, refund };
