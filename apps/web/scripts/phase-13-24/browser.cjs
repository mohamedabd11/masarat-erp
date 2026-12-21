// Direct invoice modal and booking invoice hook. Local synthetic responses, no account or external network.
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
      import {CreateDirectInvoiceModal} from './src/components/invoices/CreateDirectInvoiceModal';
      import {useCreateInvoice} from './src/hooks/useCloudFunctions';
      function Book(){
        const {createInvoice,loading}=useCreateInvoice();
        return <button disabled={loading} onClick={async()=>{
          try{ await createInvoice(window.booking||'first','aa'); window.done=true; }catch{window.lost=true}
        }}>Issue</button>
      }
      createRoot(document.getElementById('root')).render(window.direct?
        <CreateDirectInvoiceModal onClose={()=>{}} onSuccess={()=>{window.done=true}}/>:<Book/>);`},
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
    for(const locale of ['ar','en']) for(const width of [390,1366]) for(const direct of [false,true]){
      const ar=locale==='ar', requests=[], faults=[], notices=[], acknowledgements=[];
      const receipt='a'.repeat(64)+'.'+'b'.repeat(64);
      for(const device of [1,2]){
      const page=await browser.newPage({viewport:{width,height:820}});
      page.setDefaultTimeout(30000);
      page.on('dialog',async dialog=>{ notices.push(dialog.message()); await dialog.accept(); });
      page.on('pageerror',e=>faults.push(e.message));
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!=='http://localhost') return route.abort();
        if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<html lang="'+locale+'" dir="'+(ar?'rtl':'ltr')+'"><body><div id="root"></div></body></html>'});
        if(url.pathname==='/api/settings') return route.fulfill({json:{agency:{isVatRegistered:false}}});
        if(url.pathname===(direct?'/api/invoices/create-direct':'/api/invoices/create')){
          const preparation=require('../phase-13-25/probe.cjs')(route,faults);
          if(preparation)return preparation;
          const intent=route.request().headers()['x-masarat-delivery'];
          if(intent==='ack'){
            acknowledgements.push(route.request().postDataJSON());
            return route.fulfill({json:{success:true}});
          }
          if(intent!=='v2')faults.push('missing protocol header');
          requests.push(route.request().postDataJSON());
          if(requests.length===1)return route.abort('failed');
          return route.fulfill({json:{success:true,id:'synthetic',invoiceId:'synthetic',invoiceNumber:'N1',receipt,recovered:true}});
        }
        return route.abort();
      });
      await page.goto('http://localhost/');
      await page.addStyleTag({content:css});
      await page.evaluate(flag=>{window.direct=flag},direct);
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      const submit=page.locator(direct?'button[type=submit]':'button');
      if(direct){
        await page.getByPlaceholder(ar?'الاسم الكامل للعميل':'Full customer name').fill('Fixture');
        await page.locator('input[placeholder*="RUH"], input[placeholder*="الرياض"]').fill('Service');
        await page.getByPlaceholder('0.00').fill('10');
      }
      await submit.click();
      if(device===1){
        await page.waitForFunction(()=>window.lost||document.body.innerText.includes('Failed to fetch'));
        assert.equal(acknowledgements.length,0);
      }else{
        await page.waitForFunction(()=>window.done);
        assert.deepEqual(acknowledgements,[{receipt}]);
        assert.equal(notices.length,1);
        assert.ok(notices[0].includes('N1') && notices[0].includes(ar?'استُعيد':'Recovered'));
      }
      assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
      await page.close();
      }
      assert.equal(requests.length,2);
      const [{idempotencyKey:a,...first},{idempotencyKey:b,...second}]=requests;
      assert.ok(a && b && a!==b);
      assert.deepEqual(first,second);
      assert.deepEqual(faults,[]);
      rows.push({locale,width,direct,newKey:true,notice:true,ack:acknowledgements.length});
    }
    console.log(JSON.stringify(rows));
  }finally{await browser.close()}
}
main().catch(err=>{console.error(err);process.exitCode=1});
