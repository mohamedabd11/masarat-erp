import {it,expect,beforeAll,beforeEach,afterAll} from 'vitest';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {query,req,report} from '../phase-13-20/audit.test.mjs';

const local=createRequire(import.meta.url);
const {chromium}=local('@playwright/test');
const {build}=createRequire(createRequire(local.resolve('vitest/package.json')).resolve('vite/package.json'))('esbuild');
const baseline='26682b074c2c7a6dc79d2da0d3ef5447fc71d3cb';
async function bundle(old){
  return (await build({
    stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
      import {createRoot} from 'react-dom/client';
      import {CreateDirectInvoiceModal} from './src/components/invoices/CreateDirectInvoiceModal';
      createRoot(document.querySelector('main')).render(
        <CreateDirectInvoiceModal onClose={()=>{}} onSuccess={id=>window.done=id}/>);`},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'local-only',setup(api){
      if(old) api.onLoad({filter:/CreateDirectInvoiceModal\.tsx$/},()=>({
        contents:execFileSync('git',['show',baseline+':apps/web/src/components/invoices/CreateDirectInvoiceModal.tsx'],{encoding:'utf8'}),
        loader:'tsx',resolveDir:process.cwd(),
      }));
      api.onResolve({filter:/^(next-intl|@\/lib\/api-client)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const useLocale=()=>document.documentElement.lang;
        export async function apiFetch(path,options){
          if(path==='/api/settings'){
            if(!window.requested && document.body.dataset.fail==='yes'){
              window.requested=true;
              throw Error('settings offline');
            }
            return {agency:{isVatRegistered:true,vatRate:15}};
          }
          if(path!=='/api/invoices/create-direct')throw Error(path);
          return window.submitDirect(JSON.parse(options.body));
        }`}));
    }}],
  })).outputFiles[0].text;
}

let browser, direct;
const bundles={};
beforeAll(async()=>{
  direct=(await import('@/app/api/invoices/create-direct/route')).POST;
  browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true});
  report.clients=[];
});
// The imported fixture creates the agency during suite setup. Do not update
// it until all beforeAll hooks have completed.
beforeEach(async()=>{
  const agencies=await query("update agencies set is_vat_registered=true,vat_rate=15,vat_number='300000000000003' where id='aa' returning id");
  expect(agencies).toEqual([{id:'aa'}]);
});
afterAll(async()=>browser?.close());
for(const old of [false,true])for(const lang of ['ar','en']){
  it('posts a valid '+lang+' invoice through the '+(old?'original':'current')+' component',async()=>{
    const page=await browser.newPage({viewport:lang==='ar'?{width:390,height:844}:{width:1280,height:800}});
    try{
      page.setDefaultTimeout(10000);
      const calls=[];
      await page.exposeFunction('submitDirect',async body=>{
        const res=await req(direct,body);
        calls.push({keyed:!!body.idempotencyKey,status:res.status});
        if(res.status!==200)throw Error('Direct invoice rejected '+res.status);
        return res.body;
      });
      await page.route('**/*',route=>route.request().url()==='https://fixture.invalid/'
        ?route.fulfill({contentType:'text/html',body:'<html lang="'+lang+'"><body data-fail="'+(old?'no':'yes')+'"><main></main></body></html>'})
        :route.abort());
      await page.goto('https://fixture.invalid/');
      bundles[old]??=await bundle(old);
      await page.addScriptTag({content:bundles[old]});
      await page.locator('input[placeholder*="للعميل"],input[placeholder*="customer"]').first().fill('Test');
      await page.locator('input[placeholder*="تذكرة"],input[placeholder*="Flight ticket"]').first().fill('Room');
      await page.locator('input[min="0"]').first().fill('100.00');
      const quantity=page.locator('input[min="1"]').first();
      await quantity.fill('1.5');
      const observed=await quantity.inputValue();
      if(!old) {
        expect(observed).toBe('1.5');
        expect(await quantity.evaluate(node=>node.checkValidity())).toBe(false);
      }
      // Never post the historical form's transformed fractional input.
      await quantity.fill('2');
      if(!old){
        const button=page.locator('button[type=submit]');
        expect(await button.isDisabled()).toBe(true);
        expect(await page.locator('span.text-emerald-400').count()).toBe(0);
        await page.locator('[role=alert] button').click();
        await page.waitForFunction(()=>!document.querySelector('button[type=submit]').disabled);
        expect(await quantity.inputValue()).toBe('2');
      }
      const displayed=await page.locator('span.text-emerald-400').innerText();
      expect(displayed.split(' ')[0]).toBe((230).toLocaleString(lang==='ar'?'ar-SA':'en-SA',{minimumFractionDigits:2}));
      await page.locator('button[type=submit]').click();
      await page.waitForFunction(()=>!!window.done);
      const id=await page.evaluate(()=>window.done);
      const [doc]=await query(`select i.total_halalas::int gross,i.vat_halalas::int vat,
        (i.items->0->>'quantity')::int qty,
        sum(l.debit_halalas-l.credit_halalas) filter(where l.account_code='1120')::int ar,
        sum(l.credit_halalas-l.debit_halalas) filter(where l.account_code='2200')::int tax
        from invoices i join journal_lines l on i.journal_entry_id=l.entry_id and i.agency_id=l.agency_id
        where i.agency_id='aa' and i.id=$1 group by i.id`,[id]);
      report.clients.push({lang,old,observed,calls,doc,displayed,settingsRetry:!old});
      expect(calls).toEqual([{keyed:!old,status:200}]);
      expect(doc).toEqual({gross:23000,vat:3000,qty:2,ar:23000,tax:3000});
    }finally{await page.close()}
  });
}
