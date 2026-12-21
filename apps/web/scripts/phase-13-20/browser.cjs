// Isolated component test. No application server, external network or credentials.
const { chromium } = require('@playwright/test');
const { createRequire } = require('node:module');
const vitest = createRequire(require.resolve('vitest/package.json'));
const { build } = createRequire(vitest.resolve('vite/package.json'))('esbuild');
const { execFileSync } = require('node:child_process');
const { strict: assert } = require('node:assert');
const css = execFileSync('node_modules/.bin/tailwindcss',['-i','src/app/globals.css'],{encoding:'utf8'});
async function main() {
  const bundle = await build({
    stdin: {loader:'jsx',resolveDir:process.cwd(),contents:`
      import {createRoot} from 'react-dom/client';
      import {InvoiceDetailClient} from './src/components/invoices/InvoiceDetailClient';
      createRoot(document.getElementById('root')).render(<InvoiceDetailClient locale={document.documentElement.lang} invoiceId="inv"/>);`},
    write:false, bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'synthetic',setup(api){
      api.onResolve({filter:/^(next\/link|@\/lib\/api-client|@\/components\/bookings\/ProcessPaymentModal)$/},
        ({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export default ({children})=>children;
        export const ProcessPaymentModal=()=>null;
        export const apiFetch=async(path,opts)=>{
          if(opts?.method==='POST'){
            window.sent=JSON.parse(opts.body);
            return {success:true};
          }
          const settled=Boolean(window.sent);
          return {invoice:{id:'inv',agencyId:'aa',invoiceNumber:'INV-123',type:'388',status:settled?'credit_noted':'issued',
            totalHalalas:11500,subtotalHalalas:10000,vatHalalas:1500,paidHalalas:0,creditedHalalas:settled?11500:0,
            cancelledHalalas:settled?11500:0,issueDate:'2026-01-01',isEInvoice:true}};
        };`}));
    }}]
  });
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true});
  try{
    console.log(browser.version());
    const data=[];
    for(const locale of ['ar','en']) for(const width of [390,1366]){
      const ar=locale==='ar';
      const page=await browser.newPage({viewport:{width,height:800}});
      page.setDefaultTimeout(4000);
      page.on('pageerror',error=>console.error(error.message));
      await page.route('**/*',route=>route.request().url()==='http://localhost/' ?
        route.fulfill({contentType:'text/html',body:'<html lang="'+locale+'" dir="'+(ar?'rtl':'ltr')+'"><body><div id="root"></div></body></html>'}):route.abort());
      await page.goto('http://localhost/');
      await page.addStyleTag({content:css});
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const button=name=>page.getByRole('button',{name,exact:true});
      const collect=button(ar?'تسجيل دفعة':'Record Payment');
      await collect.waitFor();
      await button(ar?'إشعار دائن':'Credit Note').click();
      await page.locator('#credit-note-reason').fill('synthetic');
      await button(ar?'إصدار الإشعار الدائن':'Issue Credit Note').click();
      await page.getByText(ar?'الإشعارات الدائنة':'Credit Notes',{exact:true}).waitFor();
      const summary=await page.evaluate(()=>({total:window.sent.totalHalalas,vat:window.sent.vatHalalas,
        subtotal:window.sent.subtotalHalalas,key:!!window.sent.idempotencyKey,overflow:document.documentElement.scrollWidth>innerWidth}));
      data.push({locale,width,...summary,collect:await collect.isVisible(),
        settled:await page.getByText(ar?'تمت التسوية بالكامل':'Fully Settled',{exact:true}).isVisible()});
      await page.close();
    }
    console.log(JSON.stringify(data));
    for(const row of data) assert.deepEqual(row,{...row,total:11500,vat:1500,subtotal:10000,key:true,overflow:false,collect:false,settled:true});
  } finally {await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
