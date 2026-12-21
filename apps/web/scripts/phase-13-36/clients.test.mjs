import {it,expect,beforeAll,afterAll,vi} from 'vitest';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
// Rate limiting has its own tests; these fixtures isolate financial transitions.
vi.mock('@/lib/rate-limit',async load=>({...await load(),checkRateLimit:async()=>({success:true})}));
import {query,req,report} from '../phase-13-20/audit.test.mjs';
const local=createRequire(import.meta.url),{chromium}=local('@playwright/test');
const {build}=createRequire(createRequire(local.resolve('vitest/package.json')).resolve('vite/package.json'))('esbuild');
let browser,direct;const bundles={};
async function bundle(old=false){
  return (await build({stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {CreateDirectInvoiceModal} from './src/components/invoices/CreateDirectInvoiceModal';
    createRoot(document.querySelector('main')).render(<CreateDirectInvoiceModal onClose={()=>{}} onSuccess={id=>window.done=id}/>);`},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'local-only',setup(api){
      if(old)api.onLoad({filter:/CreateDirectInvoiceModal\.tsx$/},()=>({contents:execFileSync('git',['show',
        '26682b074c2c7a6dc79d2da0d3ef5447fc71d3cb:apps/web/src/components/invoices/CreateDirectInvoiceModal.tsx'],{encoding:'utf8'}),loader:'tsx',resolveDir:process.cwd()}));
      api.onResolve({filter:/^(next-intl|@\/lib\/api-client)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const useLocale=()=>document.documentElement.lang;
        export class ApiError extends Error { constructor(message,status,code){super(message);this.status=status;this.code=code;} }
        export async function apiFetch(path,options){
          if(path==='/api/settings'){
            if(window.settingsFail) throw Error('offline');
            return {agency:window.settings??{isVatRegistered:true,vatRate:15}};
          }
          const result=await window.submitDirect(JSON.parse(options.body));
          if(result.status!==200)throw new ApiError(result.body.error,result.status,result.body.code);
          if(window.lose){window.lose=false;throw Error('response lost');}
          return result.body;
        }`}));
    }}]})).outputFiles[0].text;
}
beforeAll(async()=>{direct=(await import('@/app/api/invoices/create-direct/route')).POST;
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});report.clients=[];});
afterAll(async()=>browser?.close());
const set=async(reg,rate)=>query("update agencies set is_vat_registered=$1,vat_rate=$2,vat_number='300000000000003' where id='aa'",[reg,rate]);
async function open(lang,old=false){
  await set(true,15);const page=await browser.newPage({viewport:lang==='ar'?{width:390,height:844}:{width:1280,height:800}});
  page.setDefaultTimeout(10000);const calls=[];
  await page.exposeFunction('submitDirect',async body=>{const res=await req(direct,body);calls.push({request:body,...res});return res;});
  await page.route('**/*',route=>route.request().url()==='https://fixture.invalid/'?route.fulfill({contentType:'text/html',body:'<html lang="'+lang+'"><body><main></main></body></html>'}):route.abort());
  await page.goto('https://fixture.invalid/');bundles[old]??=await bundle(old);await page.addScriptTag({content:bundles[old]});
  await page.locator('input[placeholder*="للعميل"],input[placeholder*="customer"]').fill(crypto.randomUUID());
  await page.locator('input[placeholder*="تذكرة"],input[placeholder*="Flight ticket"]').fill('Room');
  await page.locator('input[min="0"]').fill('100');await page.locator('input[min="1"]').fill('2');
  return {page,calls,button:page.locator('button[type=submit]')};
}
const total=async(page,lang,value)=>expect((await page.locator('span.text-emerald-400').innerText()).split(' ')[0])
  .toBe(value.toLocaleString(lang==='ar'?'ar-SA':'en-SA',{minimumFractionDigits:2}));
for(const lang of ['ar','en']){
  it('preserves fractional input and blocks it in '+lang+'; records old-client truncation',async()=>{
    for(const old of [true,false]){
      const {page,calls,button}=await open(lang,old);
      try{
        const qty=page.locator('input[min="1"]');await qty.fill('1.5');
        expect(await qty.inputValue()).toBe(old?'1':'1.5');
        if(!old){expect(await button.isDisabled()).toBe(true);expect(await qty.evaluate(el=>el.checkValidity())).toBe(false);expect(calls).toHaveLength(0);}
        // A discarded fraction cannot be reconstructed by the backend. Do not issue it.
        await qty.fill('2');await button.click();await page.waitForFunction(()=>!!window.done);
        expect(calls).toHaveLength(1);expect(calls[0].status).toBe(200);
        report.clients.push({lang,old,observed:old?'1':'1.5',postedQuantity:2});
      }finally{await page.close();}
    }
  });
  for(const scenario of ['rate','unregister','register','reload-fails','lost-response']){
    it('requires explicit review for '+scenario+' in '+lang,async()=>{
      const {page,calls,button}=await open(lang);
      try{
        if(scenario==='register'){
          // Reopen the component with initially unregistered settings.
          await page.close();
          return await registration(lang);
        }
        await total(page,lang,230);
        if(scenario==='lost-response'){
          await page.evaluate(()=>window.lose=true);await button.click();
          await page.waitForFunction(()=>document.body.textContent.includes('response lost'));
          await set(true,5);await button.click();await page.waitForFunction(()=>!!window.done);
          expect(calls).toHaveLength(2);expect(calls[0].request.idempotencyKey).toBe(calls[1].request.idempotencyKey);
          expect(calls[0].body.id).toBe(calls[1].body.id);expect(calls[0].request.expectedVat.vatRate).toBe(15);
          expect(calls[1].request.expectedVat.vatRate).toBe(15);expect(calls[1].request.idempotencyKey).toBe(calls[0].request.idempotencyKey);
          expect(calls[0].request.expectedVat).toEqual(calls[1].request.expectedVat);
        }else{
          const next={isVatRegistered:scenario!=='unregister',vatRate:5};
          await set(next.isVatRegistered,next.vatRate);await page.evaluate(next=>{window.settings=next;},next);
          if(scenario==='reload-fails')await page.evaluate(()=>window.settingsFail=true);
          await button.click();await page.waitForFunction(()=>document.body.textContent.includes(document.documentElement.lang==='ar'?'تغيّرت':'VAT settings changed'));
          expect(calls).toHaveLength(1);expect(calls[0].status).toBe(409);
          if(scenario==='reload-fails'){
            await page.locator('[role=alert] button').waitFor();expect(await button.isDisabled()).toBe(true);
            expect(await page.locator('span.text-emerald-400').count()).toBe(0);
            await page.evaluate(()=>window.settingsFail=false);await page.locator('[role=alert] button').click();
          }
          await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);
          await total(page,lang,next.isVatRegistered?210:200);expect(calls).toHaveLength(1);
          expect(await page.locator('input[min="1"]').inputValue()).toBe('2');
          await button.click();await page.waitForFunction(()=>!!window.done);
          expect(calls).toHaveLength(2);expect(calls[1].status).toBe(200);expect(calls[1].request.expectedVat).toEqual(next);
        }
        const id=await page.evaluate(()=>window.done);
        const [doc]=await query('select total_halalas::int gross,vat_halalas::int vat from invoices where id=$1',[id]);
        expect(doc.gross).toBe(scenario==='lost-response'?23000:scenario==='unregister'?20000:21000);
        report.clients.push({lang,scenario,statuses:calls.map(c=>c.status),doc});
      }finally{if(!page.isClosed())await page.close();}
    });
  }
}
async function registration(lang){
  const {page,calls,button}=await open(lang);
  try{
    await set(false,15);await page.evaluate(()=>{window.settings={isVatRegistered:false,vatRate:15};});
    await button.click();await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);
    await total(page,lang,200);expect(calls).toHaveLength(1);
    await set(true,15);await page.evaluate(()=>{window.settings={isVatRegistered:true,vatRate:15};});
    await button.click();await page.waitForFunction(()=>document.body.textContent.includes('15%'));
    await total(page,lang,230);expect(calls).toHaveLength(2);expect(calls.map(c=>c.status)).toEqual([409,409]);
    await button.click();await page.waitForFunction(()=>!!window.done);expect(calls.map(c=>c.status)).toEqual([409,409,200]);
    report.clients.push({lang,scenario:'register',statuses:[409,409,200]});
  }finally{await page.close();}
}
