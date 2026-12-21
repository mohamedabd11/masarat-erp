// Local component test. Synthetic settings and capture only, no HTTP backend.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { chromium } = require('@playwright/test');
const { build } = createRequire(createRequire(require.resolve('vitest/package.json')).resolve('vite/package.json'))('esbuild');

async function main() {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: 'jsx', contents: `
      import {createRoot} from 'react-dom/client';
      import {CreateDirectInvoiceModal} from './src/components/invoices/CreateDirectInvoiceModal';
      window.requests=[];
      createRoot(document.body.querySelector('main')).render(
        <CreateDirectInvoiceModal onClose={()=>{}} onSuccess={()=>window.done=true}/>);
    ` },
    bundle: true, write: false, jsx: 'automatic', define: {'process.env.NODE_ENV':'"production"'},
    plugins: [{name:'fixture',setup(api){
      api.onResolve({filter:/^(next-intl|@\/lib\/api-client)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const useLocale=()=>document.documentElement.lang;
        export async function apiFetch(path,options){
          if(path==='/api/settings') return {agency:{isVatRegistered:true,vatRate:15}};
          if(path!=='/api/invoices/create-direct') throw Error(path);
          window.requests.push(JSON.parse(options.body));
          return {id:'test',invoiceNumber:'fixture'};
        }`}));
    }}],
  });
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true});
  try {
    for(const lang of ['ar','en']){
      const page=await browser.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror',e=>console.error(e.message));
      await page.route('**/*',route=>route.request().url()==='https://fixture.invalid/'
        ? route.fulfill({contentType:'text/html',body:'<html lang="'+lang+'"><body><main></main></body></html>'})
        : route.abort());
      await page.goto('https://fixture.invalid/');
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const qty=page.locator('input[min="1"]');
      const prices=page.locator('input[min="0"]');
      await page.locator('input[placeholder*="للعميل"],input[placeholder*="customer"]').first().fill('Buyer');
      await page.locator('input[placeholder*="تذكرة"],input[placeholder*="Flight ticket"]').first().fill('Hotel');
      await prices.first().fill('0.02');
      await page.getByText(lang==='ar'?'إضافة بند':'Add Line',{exact:true}).click();
      await page.locator('input[placeholder*="تذكرة"],input[placeholder*="Flight ticket"]').last().fill('Taxi');
      await prices.last().fill('0.01');
      for(const q of ['0','-2','1.5','']){
        await qty.first().fill(q);
        assert.equal(await qty.first().inputValue(),q);
        assert.equal(await qty.first().evaluate(el=>el.checkValidity()),false);
        await page.locator('button[type=submit]').click();
        assert.equal(await page.evaluate(()=>window.requests.length),0);
      }
      await qty.first().fill('1');
      // Two 2-halalas lines each round to zero VAT. Aggregate rounding would show 5.
      await qty.last().fill('2');
      const total=await page.locator('span.text-emerald-400').innerText();
      assert.equal(total.split(' ')[0],(0.04).toLocaleString(lang==='ar'?'ar-SA':'en-SA',{minimumFractionDigits:2}));
      await page.locator('button[type=submit]').click();
      await page.waitForFunction(()=>window.done);
      const requests=await page.evaluate(()=>window.requests);
      assert.equal(requests.length,1);
      assert.deepEqual(requests[0].lines.map(l=>[l.quantity,l.unitPriceHalalas]),[[1,2],[2,1]]);
      console.log(JSON.stringify({lang,invalidBlocked:4,requests:1,total}));
      await page.close();
    }
  } finally { await browser.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1});
