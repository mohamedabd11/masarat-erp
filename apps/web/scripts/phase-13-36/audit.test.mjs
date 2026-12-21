import {beforeAll,it,expect,vi} from 'vitest';
// Rate limiting has its own tests; these fixtures isolate financial transitions.
vi.mock('@/lib/rate-limit',async load=>({...await load(),checkRateLimit:async()=>({success:true})}));
import {query,req,report,pool} from '../phase-13-20/audit.test.mjs';
let direct;
beforeAll(async()=>{direct=(await import('@/app/api/invoices/create-direct/route')).POST; report.vat=[];});
const body=(key,snapshot)=>({idempotencyKey:key,buyerNameAr:key,
  ...(snapshot!==undefined?{expectedVat:snapshot}:{}),
  lines:[{serviceType:'hotel',descriptionAr:'Room',quantity:2,unitPriceHalalas:10000}]});
const settings=async(reg,rate)=>query("update agencies set is_vat_registered=$1,vat_rate=$2,vat_number='300000000000003' where id='aa'",[reg,rate]);
const counts=async()=> (await query(`select (select count(*)::int from invoices) docs,
  (select count(*)::int from journal_entries) journals,(select count(*)::int from idempotency_keys) keys,
  (select coalesce(sum(current_value),0)::int from agency_counters) counters`))[0];
for(const [from,to] of [[{isVatRegistered:true,vatRate:15},{isVatRegistered:true,vatRate:5}],
  [{isVatRegistered:true,vatRate:15},{isVatRegistered:false,vatRate:15}],
  [{isVatRegistered:false,vatRate:15},{isVatRegistered:true,vatRate:15}]]){
  it('rejects changed VAT '+JSON.stringify(to)+' and issues only after reconfirmation',async()=>{
    await settings(to.isVatRegistered,to.vatRate);
    const key=crypto.randomUUID(), before=await counts();
    const rejected=await req(direct,body(key,from));
    expect(rejected.status).toBe(409);expect(rejected.body.code).toBe('VAT_SETTINGS_CHANGED');
    expect(await counts()).toEqual(before);
    const posted=await req(direct,body(key,to));expect(posted.status).toBe(200);
    const [doc]=await query('select total_halalas::int gross,vat_halalas::int vat,is_e_invoice electronic from invoices where id=$1',[posted.body.id]);
    expect(doc).toEqual({gross:20000+(to.isVatRegistered?to.vatRate*200:0),vat:to.isVatRegistered?to.vatRate*200:0,electronic:to.isVatRegistered});
    report.vat.push({from,to,rejected:rejected.status,doc});
  });
}
it('replays a completed key after settings become invalid, without another posting',async()=>{
  await settings(true,15);const b=body('replay',{isVatRegistered:true,vatRate:15});
  const first=await req(direct,b);expect(first.status).toBe(200);const before=await counts();
  await settings(true,-1);
  const replay=await req(direct,b);expect(replay.status).toBe(200);expect(replay.body.id).toBe(first.body.id);
  expect(await counts()).toEqual(before);
  expect((await req(direct,{...b,buyerNameAr:'changed'})).status).toBe(409);
});
it('validates snapshots and rejects raw fractional quantities without writes',async()=>{
  await settings(true,15);const before=await counts();
  for(const snapshot of [null,{},[],{isVatRegistered:'true',vatRate:15},{isVatRegistered:true,vatRate:-1},
    {isVatRegistered:true,vatRate:15,extra:1}])expect((await req(direct,body(crypto.randomUUID(),snapshot))).status).toBe(400);
  const fraction=body('fraction');fraction.lines[0].quantity=1.5;
  expect((await req(direct,fraction)).status).toBe(400);expect(await counts()).toEqual(before);
});
it('preserves valid old payloads without a snapshot or key',async()=>{
  await settings(true,15);const b={...body(undefined),buyerNameAr:'Legacy'};const res=await req(direct,b);expect(res.status).toBe(200);
  expect((await query('select total_halalas::int gross from invoices where id=$1',[res.body.id]))[0]).toEqual({gross:23000});
});
it('waits for a concurrent settings update and rejects the stale preview',async()=>{
  await settings(true,15);const client=await pool.connect();
  try{
    await client.query('begin');await client.query("update agencies set vat_rate=5 where id='aa'");
    const before=await counts();const pending=req(direct,body('concurrent',{isVatRegistered:true,vatRate:15}));
    let waiting=false;
    for(let n=0;n<100;n++){
      const [row]=await query("select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0");
      if(row.n){waiting=true;break;}
      await new Promise(r=>setTimeout(r,20));
    }
    expect(waiting).toBe(true);await client.query('commit');
    expect((await pending).status).toBe(409);expect(await counts()).toEqual(before);
  }finally{await client.query('rollback');client.release();}
});
it('holds the issuance snapshot until posting commits before allowing a settings update',async()=>{
  await settings(true,15);const gate=await pool.connect(), editor=await pool.connect();
  let pending,update;
  try{
    await gate.query('begin');await gate.query("select pg_advisory_xact_lock(hashtext('aa'),0)");
    pending=req(direct,body('issuance-first',{isVatRegistered:true,vatRate:15}));
    async function waitLocks(n){
      for(let i=0;i<150;i++){
        const [r]=await query("select count(*)::int n from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and cardinality(pg_blocking_pids(pid))>0");
        if(r.n>=n)return;
        await new Promise(r=>setTimeout(r,20));
      }throw Error('Expected blocked transactions: '+n);
    }
    await waitLocks(1);let edited=false;
    update=editor.query("update agencies set vat_rate=5 where id='aa'").then(()=>{edited=true;});
    await waitLocks(2);expect(edited).toBe(false);await gate.query('commit');
    const result=await pending;expect(result.status).toBe(200);await update;
    expect((await query('select total_halalas::int gross from invoices where id=$1',[result.body.id]))[0]).toEqual({gross:23000});
    expect((await query("select vat_rate from agencies where id='aa'"))[0].vat_rate).toBe(5);
  }finally{await gate.query('rollback');await pending;await update;gate.release();editor.release();}
});
it('uses the same delivery identity across snapshot and old payload formats',async()=>{
  await settings(true,15);
  const b=body('delivery',{isVatRegistered:true,vatRate:15});
  const call=async value=>{
    const res=await direct(new Request('http://localhost/',{method:'POST',headers:{'X-Masarat-Delivery':'v1'},body:JSON.stringify(value)}));
    return {status:res.status,body:await res.json()};
  };
  const first=await call(b);expect(first.status).toBe(200);const before=await counts();
  const {expectedVat,...old}=b;
  const replay=await call({...old,idempotencyKey:'delivery-other'});expect(replay.status).toBe(200);
  expect(replay.body.id).toBe(first.body.id);expect(replay.body.recovered).toBe(true);
  expect((await counts()).docs).toBe(before.docs);
});
it('supports v2 review, rolls back stale preparation and replays the final key',async()=>{
  await settings(true,15);
  const send=async(data,protocol,generation)=>{
    const r=await direct(new Request('http://localhost/',{method:'POST',headers:{'X-Masarat-Delivery':protocol,
      ...(generation?{'X-Masarat-Generation':generation}:{})},body:JSON.stringify(data)}));
    return {status:r.status,body:await r.json()};
  };
  const old=body('v2-stale',{isVatRegistered:true,vatRate:15});
  const prep=await send({request:old},'prepare');expect(prep.status).toBe(200);
  await settings(true,5);const before=await counts();
  const stale=await send(old,'v2',prep.body.generation);expect(stale.body.code).toBe('VAT_SETTINGS_CHANGED');
  expect(await counts()).toEqual(before);
  const fresh={...old,idempotencyKey:'v2-fresh',expectedVat:{isVatRegistered:true,vatRate:5}};
  const next=await send({request:fresh},'prepare');expect(next.status).toBe(200);
  const first=await send(fresh,'v2',next.body.generation);expect(first.status).toBe(200);
  await settings(false,15);
  const replay=await send(fresh,'v2',next.body.generation);expect(replay.status).toBe(200);
  expect(replay.body.id).toBe(first.body.id);expect(replay.body.recovered).toBe(true);
});
it('reconciles every new invoice against receivables, revenue and VAT',async()=>{
  const rows=await query(`select i.id,i.subtotal_halalas::int net,i.vat_halalas::int vat,i.total_halalas::int gross,
    sum(l.debit_halalas-l.credit_halalas) filter(where l.account_code='1120')::int ar,
    sum(l.credit_halalas-l.debit_halalas) filter(where l.account_code='4100')::int revenue,
    coalesce(sum(l.credit_halalas-l.debit_halalas) filter(where l.account_code='2200'),0)::int tax,
    sum(l.debit_halalas-l.credit_halalas)::int balance
    from invoices i join journal_lines l on l.entry_id=i.journal_entry_id and l.agency_id=i.agency_id group by i.id`);
  expect(rows.length).toBe(8);for(const r of rows){expect(r.ar).toBe(r.gross);expect(r.revenue).toBe(r.net);expect(r.tax).toBe(r.vat);expect(r.balance).toBe(0);}
  report.reconciliation=rows;
});
