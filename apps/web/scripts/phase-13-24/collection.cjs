// Local browser fixture. Exercise the real invoice detail, payment form and
// client recovery code after a different collection and credit settled it.
const {chromium}=require('@playwright/test');
const {createRequire}=require('node:module');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const vite=createRequire(require.resolve('vitest/package.json')).resolve('vite/package.json');
const {build}=createRequire(vite)('esbuild');
async function main(){
  const css=execFileSync('node_modules/.bin/tailwindcss',['-i','src/app/globals.css'],{encoding:'utf8'});
  const bundle=await build({
    stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
      import {createRoot} from 'react-dom/client';
      import {InvoiceDetailClient} from './src/components/invoices/InvoiceDetailClient';
      createRoot(document.getElementById('root')).render(<InvoiceDetailClient locale={document.documentElement.lang} invoiceId="inv"/>);`},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'test',setup(api){
      api.onResolve({filter:/^(next-intl|next\/link|firebase\/auth|@masarat\/firebase)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export default ({children})=>children;
        export const getApp=()=>({});
        export const useLocale=()=>document.documentElement.lang;
        export const getAuth=()=>({currentUser:{getIdToken:async()=>'synthetic'}});`}));
    }}]
  });
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true});
  const rows=[];
  const repeat=process.argv.includes('--repeat');
  try{
    for(const locale of ['ar','en'])for(const width of [390,1366]){
      const ar=locale==='ar',faults=[],notices=[],acks=[],requests=[];
      const receipt='a'.repeat(64)+'.'+'b'.repeat(64);
      const page=await browser.newPage({viewport:{width,height:820}});
      page.setDefaultTimeout(4000);
      page.on('pageerror',e=>faults.push(e.message));
      const prompts=[],keys=[];
      page.on('dialog',async d=>{
        if(d.type()==='prompt'){
          prompts.push(d.message());
          if(prompts.length===1)return d.dismiss();
          return d.accept(ar?'جديدة':'NEW');
        }
        notices.push(d.message());
        await d.accept();
      });
      await page.route('**/*',route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.origin!=='http://localhost')return route.abort();
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<html lang="'+locale+'" dir="'+(ar?'rtl':'ltr')+'"><body><div id="root"></div></body></html>'});
        if(url.pathname==='/api/banking/accounts')return route.fulfill({json:{accounts:[]}});
        if(url.pathname==='/api/invoices/inv')return route.fulfill({json:{invoice:{id:'inv',agencyId:'aa',invoiceNumber:'INV-1',type:'388',status:'issued',
          issueDate:'2026-01-01',totalHalalas:10000,subtotalHalalas:10000,vatHalalas:0,paidHalalas:0,creditedHalalas:0}}});
        if(url.pathname==='/api/payments/record'){
          if(repeat && request.headers()['x-masarat-delivery']==='prepare'){
            keys.push(request.postDataJSON().request.idempotencyKey);
            return route.fulfill({json:{generation:'c'.repeat(64),requiresReview:true}});
          }
          const preparation=require('../phase-13-25/probe.cjs')(route,faults);
          if(preparation)return preparation;
          const protocol=request.headers()['x-masarat-delivery'];
          if(protocol==='ack'){
            acks.push(request.postDataJSON());
            if(repeat)return route.fulfill({json:{success:true}});
            return route.abort('failed');
          }
          requests.push([protocol,request.postDataJSON().amountHalalas]);
          if(repeat){
            if(request.headers()['x-masarat-repeat']!=='c'.repeat(64))faults.push('missing approval');
            if(request.postDataJSON().idempotencyKey!==keys[1])faults.push('key mismatch');
            return route.fulfill({json:{success:true,recovered:false,receipt,receiptNumber:'REC-02',
              paymentId:'pay-2',remainingDueHalalas:9000,invoiceStatus:'partial'}});
          }
          return route.fulfill({json:{success:true,recovered:true,receipt,receiptNumber:'REC-01',paymentId:'pay',
            remainingDueHalalas:0,invoiceStatus:'settled',
            currentInvoice:{type:'388',status:'paid',totalHalalas:10000,paidHalalas:3000,creditedHalalas:7000,cancelledHalalas:7000}}});
        }
        return route.abort();
      });
      await page.goto('http://localhost/');
      await page.addStyleTag({content:css});
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const action=page.getByRole('button',{name:ar?'تسجيل دفعة':'Record Payment',exact:true});
      await action.click();
      await page.locator('input[type=number]').first().fill('10');
      await page.locator('button[type=submit]').click();
      if(repeat){
        await page.getByText(ar?'لم تُرسل عملية جديدة':'No new transaction was sent',{exact:false}).waitFor();
        assert.deepEqual([requests.length,acks.length,prompts.length],[0,0,1]);
        await page.locator('button[type=submit]').click();
        await page.getByText('REC-02',{exact:false}).waitFor();
        assert.equal(prompts.length,2);
        assert.ok(prompts.every(x=>x.includes(ar?'جديدة':'NEW')));
        assert.ok(keys[0] && keys[0]===keys[1]);
        assert.deepEqual(acks,[{receipt}]);
        assert.deepEqual(requests,[['v2',1000]]);
        assert.deepEqual([...notices,...faults],[]);
        rows.push({locale,width,cancelledPosts:0,approvedPosts:requests.length,confirmations:acks.length});
        await page.close();
        continue;
      }
      await page.getByText('REC-01',{exact:false}).waitFor();
      const restored=await page.getByText(ar?'استُعيد سند القبض السابق':'Previous receipt recovered',{exact:true}).isVisible();
      await page.getByRole('button',{name:ar?'إغلاق':'Close',exact:true}).last().click();
      await page.getByText(ar?'تمت التسوية بالكامل':'Fully Settled',{exact:true}).waitFor();
      assert.deepEqual(acks,[{receipt},{receipt}]);
      assert.deepEqual(requests,[['v2',1000]]);
      assert.equal(notices.length,2);
      assert.ok(notices[1].includes('REC-01') && notices[1].includes(ar?'تعذّر':'failed'));
      assert.ok(notices[0].includes('REC-01'));
      assert.deepEqual(faults,[]);
      rows.push({locale,width,restored,visible:await action.isVisible(),lostAck:true,settled:true});
      await page.close();
    }
    console.log(JSON.stringify(rows));
    if(!repeat)assert(rows.every(r=>r.restored&&!r.visible));
  }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
