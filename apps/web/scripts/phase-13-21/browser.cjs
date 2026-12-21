// Real refund modal + hook. Local synthetic responses, no account or external network.
const { chromium } = require('@playwright/test');
const { createRequire } = require('node:module');
const { strict: assert } = require('node:assert');
const { execFileSync } = require('node:child_process');
const vite = createRequire(require.resolve('vitest/package.json')).resolve('vite/package.json');
const { build } = createRequire(vite)('esbuild');
async function main() {
  const css=execFileSync('node_modules/.bin/tailwindcss',['-i','src/app/globals.css'],{encoding:'utf8'});
  const bundle=await build({
    stdin:{loader:'jsx',resolveDir:process.cwd(),contents:`
      import {createRoot} from 'react-dom/client';
      import {ProcessRefundModal} from './src/components/bookings/ProcessRefundModal';
      createRoot(document.getElementById('root')).render(
        <ProcessRefundModal agencyId="aa" bookingId="b" invoiceId="sale" paidAmountHalalas={8000}
          onClose={()=>{}} onSuccess={()=>{window.done=true}}/>);`},
    write:false,bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'local',setup(api){
      api.onResolve({filter:/^(next-intl|firebase\/auth|@masarat\/firebase)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const useLocale=()=>document.documentElement.lang;
        export const getApp=()=>({});
        export const getAuth=()=>({currentUser:{getIdToken:async()=>'synthetic'}});`}));
    }}],
  });
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true});
  const rows=[];
  try {
    for(const locale of ['ar','en']) for(const width of [390,1366]) for(const missing of [false,true]){
      const page=await browser.newPage({viewport:{width,height:820}});
      page.setDefaultTimeout(7000);
      const ar=locale==='ar', requests=[], faults=[];
      page.on('pageerror',e=>faults.push(e.message));
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!=='http://localhost') return route.abort();
        if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<html lang="'+locale+'" dir="'+(ar?'rtl':'ltr')+'"><body><div id="root"></div></body></html>'});
        if(url.pathname==='/api/banking/accounts') return route.fulfill({json:{accounts:[]}});
        if(url.pathname==='/api/invoices/sale') return route.fulfill(missing?{status:503,json:{error:'offline'}}:{json:{invoice:{id:'sale',cancelledHalalas:2000}}});
        if(url.pathname==='/api/refunds/process'){
          const preparation=require('../phase-13-25/probe.cjs')(route,faults);
          if(preparation)return preparation;
          requests.push(route.request().postDataJSON());
          if(requests.length===1) return route.abort('failed');
          return route.fulfill({json:{success:true,creditNoteId:'note',refundAmountHalalas:900}});
        }
        return route.abort();
      });
      await page.goto('http://localhost/');
      await page.addStyleTag({content:css});
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const submit=page.locator('button[type=submit]');
      await page.locator(missing?'[role=alert]':'[role=status]').waitFor();
      if(missing) assert(await submit.isDisabled());
      else {
        const amount=page.locator('input[type=number]').first();
        await amount.fill('10');
        await page.locator('textarea').fill('fixture');
        await submit.click();
        await amount.fill('9');
        await submit.click();
        assert.equal(requests.length,0);
        await submit.click();
        await page.getByText('تعذّر الاتصال بالخادم',{exact:false}).waitFor();
        await submit.click();
        await submit.click();
        await page.waitForFunction(()=>window.done===true);
        assert.equal(requests.length,2);
        assert.deepEqual(requests[0],requests[1]);
        assert(requests[0].idempotencyKey);
        assert.equal(requests[0].expectedCancelledHalalas,2000);
        assert.equal(requests[0].refundAmountHalalas,900);
      }
      assert.deepEqual(faults,[]);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      rows.push({locale,width,missing,requests:requests.length});
      await page.close();
    }
    console.log(browser.version(),JSON.stringify(rows));
  } finally {await browser.close()}
}
main().catch(e=>{console.error(e); process.exitCode=1});
