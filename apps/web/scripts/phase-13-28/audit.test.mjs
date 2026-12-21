import {it,expect,vi} from 'vitest';
import {mode,query,report,seed} from '../phase-13-20/audit.test.mjs';

import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { runWithTenant } from '@/lib/tenant-context';
const auth=async()=>{
  const spy=vi.spyOn(await import('@/lib/api-auth'),'verifyAuth');
  return (uid,agencyId='aa')=>spy.mockResolvedValue({uid,agencyId,role:'owner'});
};
const pay=async()=> (await import('@/app/api/payments/record/route')).POST;
const input=(id,key)=>({invoiceId:id,bookingId:id,paymentMethod:'bank_transfer',amountHalalas:1000,idempotencyKey:key});
async function send(fn,data,protocol,stamp,approved){
  const headers={'Content-Type':'application/json'};
  if(protocol)headers['X-Masarat-Delivery']=protocol;
  if(stamp)headers['X-Masarat-Generation']=stamp.generation;
  if(approved)headers['X-Masarat-Repeat']=stamp.generation;
  const res=await fn(new Request('http://localhost/',{method:'POST',headers,body:JSON.stringify(data)}));
  return {status:res.status,body:await res.json()};
}
async function prepare(fn,request){
  const r=await send(fn,{request},'prepare');
  expect(r.status).toBe(200);
  expect(Object.keys(r.body).sort()).toEqual(['generation','requiresReview']);
  return r.body;
}
const ack=(fn,r)=>send(fn,{receipt:r.body.receipt},'ack');
const totals=async id=>(await query('select count(*)::int n, sum(amount_halalas)::int paid from payments where invoice_id=$1',[id]))[0];

for (const stale of [false,true]) {
  it('detects a headerless posting '+(stale?'after':'before')+' preparation by another employee', async()=>{
    const fn=await pay(),as=await auth(),id=stale?'delay':'transition';
    await seed(id);
    const a=input(id,id+'A'),b=input(id,id+'B');
    as('second');
    const old=stale?await prepare(fn,b):null;
    as('first');
    const first=await send(fn,a);
    expect(first.status).toBe(200);
    expect(first.body.receipt).toBeUndefined();
    expect(await send(fn,a)).toEqual(first);
    as('second');
    const current=await prepare(fn,b);
    const response=await send(fn,b,'v2',old??current);
    report[id]={review:current.requiresReview,status:response.status,...await totals(id)};
    expect(report[id]).toEqual({review:true,status:409,n:1,paid:1000});
    expect(response.body.paymentId).toBeUndefined();
    expect(response.body.receipt).toBeUndefined();
    const approved=await send(fn,b,'v2',current,true);
    expect(approved.status).toBe(200);
    expect((await ack(fn,approved)).status).toBe(200);
    expect(await totals(id)).toEqual({n:2,paid:2000});
  });
}

const socketPath='/workspace/audit1328/socket/masarat1328_'+mode+'.sock';
function peer(path,body={},protocol,stamp,approve=false){
  const headers={'Content-Type':'application/json'};
  if(protocol)headers['X-Masarat-Delivery']=protocol;
  if(stamp)headers['X-Masarat-Generation']=stamp.generation;
  if(approve)headers['X-Masarat-Repeat']=stamp.generation;
  return new Promise((resolve,reject)=>{
    const req=request({socketPath,path,headers,method:'POST',agent:false},res=>{
      let raw='';
      res.on('data',p=>raw+=p);
      res.on('error',reject);
      res.on('end',()=>{
        try{resolve({status:res.statusCode,body:JSON.parse(raw)})}catch(err){reject(err)}
      });
    });
    req.on('error',reject);
    req.setTimeout(20000,()=>req.destroy(Error('peer timeout')));
    req.end(JSON.stringify(body));
  });
}

if(!mode.includes('_before_')){
  it('preserves legacy compatibility, permits an explicit transition and rolls back failed claims',async()=>{
    const fn=await pay(),as=await auth();
    as('cashier');
    const first=input('roll','roll1');
    expect((await send(fn,first)).status).toBe(404);
    await seed('roll');
    expect((await prepare(fn,first)).requiresReview).toBe(false);
    expect((await send(fn,first)).status).toBe(200);
    expect((await send(fn,input('roll','roll2'))).status).toBe(200);
    const next=input('roll','roll3');
    vi.stubEnv('MASARAT_LEGACY_REVIEW','required');
    expect((await send(fn,next)).status).toBe(409);
    expect((await send(fn,next,'v1')).status).toBe(409);
    expect((await send(fn,first)).status).toBe(200);
    as('other');
    expect((await send(fn,first)).status).toBe(409);
    as('other','bb');
    expect((await prepare(fn,next)).requiresReview).toBe(false);
    report.compatibility=await totals('roll');
    expect(report.compatibility).toEqual({n:2,paid:2000});
  });

  it('recovers dropped POST and ACK responses and serializes independent server processes',async()=>{
    const child=spawn(process.execPath,['node_modules/vitest/vitest.mjs','run','--config',
      'scripts/phase-13-28/vitest.config.mjs','--minWorkers=1','--maxWorkers=1','--pool=forks'],
      {env:{...process.env,MASARAT_PEER:'yes',MASARAT_LEGACY_REVIEW:'required'},stdio:['ignore','pipe','pipe']});
    let log='';
    for(const stream of [child.stdout,child.stderr])stream.on('data',part=>log+=part);
    const done=new Promise(resolve=>child.once('exit',code=>resolve(code)));
    let ready;
    try{
      for(let i=0;i<600 && !ready && child.exitCode===null;i++){
        try{ready=(await peer('/ready')).body}catch{await delay(150)}
      }
      if(!ready)throw Error('peer not ready '+log);
      const [local]=await query('select pg_backend_pid() pid');
      expect(ready.node).not.toBe(process.pid);
      expect(ready.pg).not.toBe(local.pid);
      const fn=await pay(),as=await auth();
      const localPost=(...args)=>runWithTenant('aa',()=>send(fn,...args));
      as('peer');
      await seed('lost');
      const a=input('lost','lost1');
      const stamp=await prepare(fn,a);
      await expect(peer('/lose',a,'v2',stamp)).rejects.toMatchObject({code:'ECONNRESET'});
      expect(await totals('lost')).toEqual({n:1,paid:1000});
      const recovered=await localPost(a,'v2',stamp);
      expect(recovered.body.recovered).toBe(true);
      await expect(peer('/lose',{receipt:recovered.body.receipt},'ack')).rejects.toMatchObject({code:'ECONNRESET'});
      expect((await ack(fn,recovered)).status).toBe(200);
      expect((await prepare(fn,input('lost','lost2'))).requiresReview).toBe(true);
      as('local');
      expect((await localPost(a,'v2',stamp)).status).toBe(409);
      const races={mixed:0,modern:0,approved:0};
      for(let i=0;i<30;i++){
        const id='pair'+i;
        await seed(id);
        for(const approve of [false,true]){
          const left=input(id,id+'L'+Number(approve)),right=input(id,id+'R'+Number(approve));
          const s=await prepare(fn,left);
          expect(s.requiresReview).toBe(approve);
          const mixed=!approve && i%2===0;
          const remote=mixed?null:await peer('/',{request:right},'prepare');
          if(remote)expect(remote.body.requiresReview).toBe(approve);
          const both=await Promise.all([
            localPost(left,'v2',s,approve),
            mixed?peer('/',right):peer('/',right,'v2',remote.body,approve),
          ]);
          expect(both.map(x=>x.status).sort()).toEqual([200,409]);
          const loser=both.find(x=>x.status===409);
          expect(loser.body.receipt).toBeUndefined();
          expect(loser.body.paymentId).toBeUndefined();
          const winner=both.find(x=>x.status===200);
          if(winner.body.receipt){
            const confirm=winner===both[0]?await ack(fn,winner):await peer('/',{receipt:winner.body.receipt},'ack');
            expect(confirm.status).toBe(200);
          }
          const n=approve?2:1;
          expect(await totals(id)).toEqual({n,paid:1000*n});
          races[approve?'approved':mixed?'mixed':'modern']++;
        }
      }
      report.instances={separateNode:true,separatePG:true,dropped:2,races,lost:await totals('lost')};
      expect(report.instances.lost).toEqual({n:1,paid:1000});
    }finally{
      if(ready)await peer('/stop').catch(()=>{});
      else child.kill();
      const code=await done;
      if(code!==0)throw Error('peer failed '+log);
    }
  });
}
