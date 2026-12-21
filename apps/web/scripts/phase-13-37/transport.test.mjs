import {it,expect,beforeAll,afterAll,vi} from 'vitest';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
// This suite tests delivery and posting, independently of distributed limiting.
vi.mock('@/lib/rate-limit',async load=>({...await load(),checkRateLimit:async()=>({success:true})}));
import {query,report} from '../phase-13-20/audit.test.mjs';
const require=createRequire(import.meta.url),{chromium}=require('@playwright/test');
const {build}=createRequire(createRequire(require.resolve('vitest/package.json')).resolve('vite/package.json'))('esbuild');
const path='/api/invoices/create-direct';
let browser,direct,settings,script;const scripts={};
beforeAll(async()=>{
  direct=(await import('@/app/api/invoices/create-direct/route')).POST;
  settings=(await import('@/app/api/settings/route')).GET;
  const options={stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {CreateDirectInvoiceModal} from './src/components/invoices/CreateDirectInvoiceModal';
    import {apiFetch} from './src/lib/api-client';
    window.apiFetch=apiFetch;
    window.mount=()=>createRoot(document.querySelector('main')).render(<CreateDirectInvoiceModal onClose={()=>{}} onSuccess={(id,number)=>window.done={id,number}}/>);
    window.mount();`},bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'synthetic-auth-only',setup(api){
      api.onResolve({filter:/^(next-intl|firebase\/auth|@masarat\/firebase)$/},({path})=>({path,namespace:'synthetic'}));
      api.onLoad({filter:/.*/,namespace:'synthetic'},({path})=>({contents:path==='next-intl'
        ?'export const useLocale=()=>document.documentElement.lang;'
        :path==='firebase/auth'?`export const getAuth=()=>({currentUser:{getIdToken:async force=>force?'synthetic-fresh':'synthetic'}});`
        :'export const getApp=()=>({});'}));
    }}]};
  script=(await build(options)).outputFiles[0].text;scripts.current=script;
  for(const version of ['26682b074c2c7a6dc79d2da0d3ef5447fc71d3cb','5f11eee674a72ae1c01fbf105a95ab6923263054']){
    scripts[version]=(await build({...options,plugins:[{name:'historical-client',setup(api){
      api.onLoad({filter:/(CreateDirectInvoiceModal\.tsx|api-client\.ts|confirm-delivery\.ts)$/},({path})=>{
        if(version.startsWith('26682')&&path.endsWith('confirm-delivery.ts'))return;
        const relative=path.slice(process.cwd().length+1);
        return {contents:execFileSync('git',['show',version+':apps/web/'+relative],{encoding:'utf8'}),loader:path.endsWith('.tsx')?'tsx':'ts',resolveDir:path.slice(0,path.lastIndexOf('/'))};
      });
    }},...options.plugins]})).outputFiles[0].text;
  }
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});report.transport=[];
});
afterAll(async()=>browser?.close());
async function vat(rate=15){await query("update agencies set is_vat_registered=true,vat_rate=$1,vat_number='300000000000003' where id='aa'",[rate]);}
const count=async()=>Number((await query('select count(*)::int n from invoices'))[0].n);
async function open(lang,buyer=crypto.randomUUID(),fault={}){
  const page=await browser.newPage({viewport:lang==='ar'?{width:390,height:844}:{width:1280,height:800}}),calls=[],dialogs=[];
  page.setDefaultTimeout(10000);
  page.on('dialog',async d=>{dialogs.push({type:d.type(),message:d.message()});
    if(d.type()==='prompt')await d.accept(fault.approveRepeat?(lang==='ar'?'جديدة':'NEW'):'');else await d.accept();});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html lang="'+lang+'"><body><main></main></body></html>'});
    if(url.pathname!=='/api/settings'&&url.pathname!==path)return route.abort();
    const protocol=req.headers()['x-masarat-delivery']??(url.pathname==='/api/settings'?'settings':'legacy');
    const body=req.postData()?JSON.parse(req.postData()):undefined;
    if(fault.unauthorized===protocol){
      fault.unauthorized=null;calls.push({protocol,status:401});return route.fulfill({status:401,json:{error:'Expired synthetic token'}});
    }
    if(fault.ackFailures&&protocol==='ack'){
      fault.ackFailures--;calls.push({protocol,status:503});return route.fulfill({status:503,json:{error:'Synthetic receipt outage'}});
    }
    const request=new Request(req.url(),{method:req.method(),headers:req.headers(),...(req.postData()?{body:req.postData()}:{})});
    const res=await (url.pathname==='/api/settings'?settings:direct)(request),result=await res.json();
    calls.push({protocol,status:res.status,body,result,authenticated:!!req.headers().authorization,freshToken:req.headers().authorization==='Bearer synthetic-fresh'});
    if(fault.prepared&&protocol==='prepare')await fault.prepared();
    if(fault.corrupt===protocol&&res.status===200){fault.corrupt=null;return route.fulfill({status:200,contentType:'application/json',body:'{'});}
    if(fault.lose===protocol&&res.status===200){fault.lose=null;return route.abort('failed');}
    return route.fulfill({status:res.status,json:result});
  });
  await page.goto('https://fixture.invalid/');await page.addScriptTag({content:scripts[fault.version??'current']});
  await page.locator('input[placeholder*="للعميل"],input[placeholder*="customer"]').fill(buyer);
  await page.locator('input[placeholder*="تذكرة"],input[placeholder*="Flight ticket"]').fill('Room');
  await page.locator('input[min="0"]').fill('100');await page.locator('input[min="1"]').fill('2');
  await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);
  return {page,calls,dialogs,button:page.locator('button[type=submit]')};
}
const waitDone=async page=>{await page.waitForFunction(()=>!!window.done);return page.evaluate(()=>window.done);};
const errorReady=async page=>{await page.locator('div.border-red-200').waitFor();await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);};
async function verifyDoc(id,gross=23000){
  const [row]=await query(`select i.total_halalas::int gross,i.vat_halalas::int vat,
    sum(l.debit_halalas-l.credit_halalas)::int balance,
    sum(l.debit_halalas-l.credit_halalas) filter(where account_code='1120')::int ar
    from invoices i join journal_lines l on l.entry_id=i.journal_entry_id and l.agency_id=i.agency_id where i.id=$1 group by i.id`,[id]);
  expect(row).toEqual({gross,vat:gross-20000,balance:0,ar:gross});return row;
}
for(const lang of ['ar','en']){
  it('delivers through the actual prepare/post/ack stack in '+lang,async()=>{
    await vat();const before=await count(),c=await open(lang);
    try{await c.button.click();const done=await waitDone(c.page);
      expect(c.calls.map(x=>x.protocol)).toEqual(['settings','prepare','v2','ack']);
      expect(c.calls.every(x=>x.status===200&&x.authenticated)).toBe(true);
      expect(await count()).toBe(before+1);report.transport.push({lang,case:'normal',doc:await verifyDoc(done.id)});
    }finally{await c.page.close();}
  });
  it('reconfirms VAT through the actual transport in '+lang,async()=>{
    await vat();const before=await count(),c=await open(lang);
    try{await vat(5);await c.button.click();await errorReady(c.page);
      expect(await count()).toBe(before);expect(c.calls.map(x=>[x.protocol,x.status])).toEqual([
        ['settings',200],['prepare',200],['v2',409],['settings',200]]);
      await c.button.click();const done=await waitDone(c.page);expect(await count()).toBe(before+1);
      const posts=c.calls.filter(x=>x.protocol==='v2');expect(posts[0].body.idempotencyKey).not.toBe(posts[1].body.idempotencyKey);
      report.transport.push({lang,case:'vat',doc:await verifyDoc(done.id,21000)});
    }finally{await c.page.close();}
  });
  it('recovers a lost committed response after VAT changes in '+lang,async()=>{
    await vat();const before=await count(),c=await open(lang,undefined,{lose:'v2'});
    try{await c.button.click();await errorReady(c.page);expect(await count()).toBe(before+1);
      await vat(5);await c.button.click();const done=await waitDone(c.page);
      expect(await count()).toBe(before+1);const posts=c.calls.filter(x=>x.protocol==='v2');
      expect(posts).toHaveLength(2);expect(posts[0].body).toEqual(posts[1].body);expect(posts[1].result.recovered).toBe(true);
      expect(c.dialogs).toHaveLength(1);expect(c.dialogs[0].message).toContain(done.number);
      report.transport.push({lang,case:'lost-post',doc:await verifyDoc(done.id)});
    }finally{await c.page.close();}
  });
  it('retries only failed acknowledgements and recovers from another tab in '+lang,async()=>{
    await vat();const before=await count(),buyer=crypto.randomUUID(),c=await open(lang,buyer,{ackFailures:2});let other;
    try{await c.button.click();const done=await waitDone(c.page);
      expect(c.calls.filter(x=>x.protocol==='v2')).toHaveLength(1);expect(c.calls.filter(x=>x.protocol==='ack')).toHaveLength(2);
      expect(c.dialogs).toHaveLength(1);expect(c.dialogs[0].message).toContain(done.number);
      other=await open(lang,buyer);await other.button.click();const recovered=await waitDone(other.page);
      expect(recovered.id).toBe(done.id);expect(other.calls.find(x=>x.protocol==='v2').result.recovered).toBe(true);
      expect(await count()).toBe(before+1);report.transport.push({lang,case:'lost-ack',doc:await verifyDoc(done.id)});
    }finally{await c.page.close();await other?.page.close();}
  });
  it('refreshes synthetic authentication after a rejected posting in '+lang,async()=>{
    await vat();const before=await count(),c=await open(lang,undefined,{unauthorized:'v2'});
    try{await c.button.click();const done=await waitDone(c.page);
      expect(c.calls.filter(x=>x.protocol==='v2').map(x=>x.status)).toEqual([401,200]);
      expect(c.calls.filter(x=>x.protocol==='prepare')).toHaveLength(1);
      expect(c.calls.filter(x=>x.protocol==='v2'&&x.status===200)[0].freshToken).toBe(true);
      expect(await count()).toBe(before+1);
      report.transport.push({lang,case:'refresh',doc:await verifyDoc(done.id)});
    }finally{await c.page.close();}
  });
  it('requires an explicit decision before repeating an acknowledged invoice in '+lang,async()=>{
    await vat();const before=await count(),buyer=crypto.randomUUID(),c=await open(lang,buyer);let cancel,repeat;
    try{await c.button.click();const first=await waitDone(c.page);
      cancel=await open(lang,buyer);await cancel.button.click();await errorReady(cancel.page);
      expect(cancel.calls.filter(x=>x.protocol==='v2')).toHaveLength(0);expect(cancel.dialogs[0].type).toBe('prompt');
      expect(await count()).toBe(before+1);
      repeat=await open(lang,buyer,{approveRepeat:true});await repeat.button.click();const second=await waitDone(repeat.page);
      expect(second.id).not.toBe(first.id);expect(await count()).toBe(before+2);
      report.transport.push({lang,case:'repeat',docs:[await verifyDoc(first.id),await verifyDoc(second.id)]});
    }finally{await c.page.close();await cancel?.page.close();await repeat?.page.close();}
  });
  it('does not duplicate after losing a committed acknowledgement response in '+lang,async()=>{
    await vat();const before=await count(),c=await open(lang,undefined,{lose:'ack'});
    try{await c.button.click();const done=await waitDone(c.page);
      expect(c.calls.filter(x=>x.protocol==='ack').map(x=>x.status)).toEqual([200,200]);
      expect(c.calls.filter(x=>x.protocol==='v2')).toHaveLength(1);expect(c.dialogs).toHaveLength(0);
      const post=c.calls.find(x=>x.protocol==='v2');
      const [revision]=await query("select current_value::int n from agency_counters where counter_type like 'delivery:v1:%' and counter_type=(select id from idempotency_keys where result is null and id like 'delivery:v1:%' and id=$1)",
        ['delivery:v1:'+ (await import('@/lib/posting-delivery')).fingerprint(['aa','synthetic','directInvoice',post.result.receipt.slice(0,64)])]);
      expect(revision.n).toBe(1);expect(await count()).toBe(before+1);
      report.transport.push({lang,case:'lost-ack-response',doc:await verifyDoc(done.id)});
    }finally{await c.page.close();}
  });
  it('reprepares the same key after a truncated JSON success response in '+lang,async()=>{
    await vat();const before=await count(),c=await open(lang,undefined,{corrupt:'v2'});
    try{await c.button.click();await errorReady(c.page);expect(await count()).toBe(before+1);
      await c.button.click();const done=await waitDone(c.page);
      const posts=c.calls.filter(x=>x.protocol==='v2');expect(posts).toHaveLength(2);
      expect(posts[0].body).toEqual(posts[1].body);expect(posts[1].result.recovered).toBe(true);
      expect(c.calls.filter(x=>x.protocol==='prepare')).toHaveLength(2);expect(await count()).toBe(before+1);
      report.transport.push({lang,case:'truncated-json',doc:await verifyDoc(done.id)});
    }finally{await c.page.close();}
  });
  it('keeps two simultaneously prepared tabs on one pending invoice in '+lang,async()=>{
    await vat();const before=await count(),buyer=crypto.randomUUID();let n=0,release;
    const gate=new Promise(r=>release=r);
    const prepared=async()=>{if(++n===2)release();await gate;};
    const one=await open(lang,buyer,{prepared,ackFailures:2}),two=await open(lang,buyer,{prepared,ackFailures:2});
    try{
      await Promise.all([one.button.click(),two.button.click()]);
      const [a,b]=await Promise.all([waitDone(one.page),waitDone(two.page)]);
      expect(a.id).toBe(b.id);expect(await count()).toBe(before+1);
      const posts=[...one.calls,...two.calls].filter(x=>x.protocol==='v2');
      expect(posts).toHaveLength(2);expect(posts.filter(x=>x.result.recovered)).toHaveLength(1);
      expect(posts[0].body.idempotencyKey).not.toBe(posts[1].body.idempotencyKey);
      report.transport.push({lang,case:'two-tabs',doc:await verifyDoc(a.id)});
    }finally{release();await one.page.close();await two.page.close();}
  });

  for(const version of ['26682b074c2c7a6dc79d2da0d3ef5447fc71d3cb','5f11eee674a72ae1c01fbf105a95ab6923263054']){
    it('accepts a valid historical client '+version.slice(0,7)+' through its actual API layer in '+lang,async()=>{
      await vat();const before=await count(),c=await open(lang,undefined,{version});
      try{
        const qty=c.page.locator('input[min="1"]');await qty.fill('1.5');
        const truncated=version.startsWith('26682');expect(await qty.inputValue()).toBe(truncated?'1':'1.5');
        await qty.fill('2');await c.button.click();const done=await waitDone(c.page);
        expect(await count()).toBe(before+1);
        const post=c.calls.find(x=>x.protocol===(truncated?'legacy':'v2')&&Array.isArray(x.body?.lines));
        expect(post.body.expectedVat).toBeUndefined();expect(!!post.body.idempotencyKey).toBe(!truncated);
        expect(c.calls.map(x=>x.protocol)).toEqual(truncated?['settings','legacy']:['settings','prepare','v2','ack']);
        report.transport.push({lang,case:'historical',version,truncated,postedQuantity:2,doc:await verifyDoc(done.id)});
      }finally{await c.page.close();}
    });
  }

}
