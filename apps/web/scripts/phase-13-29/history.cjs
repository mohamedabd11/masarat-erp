// Use the actual older payment modal, UI dependencies and network hook from Git.
// No history is checked out. The browser connects only to the local route fixture.
const {createRequire}=require('node:module');
const {execFileSync}=require('node:child_process');
const {relative}=require('node:path');
const {chromium}=require('@playwright/test');
const {build}=createRequire(createRequire(require.resolve('vitest/package.json')).resolve('vite/package.json'))('esbuild');
const versions=[
  ['cb06f01b7968072528338b1dd023cc1ea1a6bfa9','headerless'],
  ['6ed16dbd08182eaf30bacd8a694443b713158f2d','v1'],
];
async function bundle(ref){
  return (await build({
    stdin:{resolveDir:process.cwd(),loader:'jsx',contents:`
      import {createRoot} from 'react-dom/client';
      import {ProcessPaymentModal} from './src/components/bookings/ProcessPaymentModal';
      const id=document.body.dataset.id;
      createRoot(document.getElementById('root')).render(<ProcessPaymentModal
        invoiceId={id} bookingId={id} agencyId="aa" remainingDueHalalas={10000}
        onClose={()=>window.closedForm=true} onSuccess={()=>window.reportedSuccess=true}/>);`},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'historical-source',setup(api){
      api.onResolve({filter:/^(next-intl|next\/link|firebase\/auth|@masarat\/firebase)$/},({path})=>({path,namespace:'fixture'}));
      api.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export default ({children})=>children;
        export const useLocale=()=>document.documentElement.lang;
        export const getApp=()=>({});
        export const getAuth=()=>({currentUser:{getIdToken:async()=>'synthetic'}});`}));
      api.onLoad({filter:/\/src\/.*\.tsx?$/},({path})=>{
        const file=relative(process.cwd(),path);
        if(!file.startsWith('src/'))return;
        return {contents:execFileSync('git',['show',ref+':apps/web/'+file],{encoding:'utf8'}),
          loader:file.endsWith('.tsx')?'tsx':'ts'};
      });
    }}]
  })).outputFiles[0].text;
}

module.exports=async function exercise(invoke,verify){
  const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true});
  const scenarios=[];
  try{
    for(const [ref,expected] of versions){
      const js=await bundle(ref);
      for(const locale of ['ar','en'])for(const width of [390,1366]){
        const id=[expected,locale,width].join('-');
        const page=await browser.newPage({viewport:{width,height:820}});
        const calls=[],faults=[];
        page.on('pageerror',error=>faults.push(error.message));
        await page.route('**/*',async route=>{
          try{
            const req=route.request(),url=new URL(req.url());
            if(url.origin!=='http://localhost')return route.abort();
            if(url.pathname==='/')return route.fulfill({contentType:'text/html',
              body:'<html lang="'+locale+'"><body data-id="'+id+'"><div id="root"></div></body></html>'});
            if(url.pathname==='/api/banking/accounts')return route.fulfill({json:{accounts:[]}});
            if(url.pathname!=='/api/payments/record')return route.abort();
            const body=req.postDataJSON(),protocol=req.headers()['x-masarat-delivery'];
            const answer=await invoke(id,body,protocol,calls.length===0);
            calls.push({protocol:protocol??'headerless',key:body.idempotencyKey,status:answer.status});
            return route.fulfill({status:answer.status,json:await answer.json()});
          }catch(e){faults.push(String(e));await route.abort()}
        });
        await page.goto('http://localhost/');
        await page.addScriptTag({content:js});
        await page.locator('input[type=number]').first().fill('10');
        for(let attempt=1;attempt<=2;attempt++){
          const done=page.waitForResponse(r=>r.url().endsWith('/api/payments/record'));
          await page.locator('button[type=submit]').click();
          await done;
          await page.getByText('سبق تسجيل عملية مطابقة',{exact:false}).waitFor();
          await page.waitForFunction(()=>!document.querySelector('button[type=submit]')?.disabled);
          await page.waitForTimeout(250);
          if(calls.length!==attempt)throw Error('unexpected retry');
        }
        const success=await page.evaluate(()=>!!window.reportedSuccess||!!window.closedForm);
        const outcome={expected,locale,width,success,faults,stable:!!calls[0].key&&calls[0].key===calls[1].key,
          statuses:calls.map(x=>x.status),protocols:calls.map(x=>x.protocol)};
        await verify(id,outcome);
        scenarios.push(outcome);
        await page.close();
      }
    }
  }finally{await browser.close()}
  return scenarios;
};
