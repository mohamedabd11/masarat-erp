// Local component acceptance harness. Real subscription/permission components; synthetic GET responses only.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/workspace/uat37-fixes/ui');fs.mkdirSync(out,{recursive:true});
const messages={ar:JSON.parse(fs.readFileSync(source+'/messages/ar.json')),en:JSON.parse(fs.readFileSync(source+'/messages/en.json'))};
const stubs={
 'next-intl':`const messages=${JSON.stringify(messages)};export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';export const useTranslations=(ns='')=>(key,values={})=>{const value=(ns?ns+'.':'')+key;let result=value.split('.').reduce((v,k)=>v?.[k],messages[useLocale()])??key;for(const [k,v]of Object.entries(values))result=String(result).replace('{'+k+'}',String(v));return result;};`,
 '@masarat/firebase':`const role=new URLSearchParams(location.search).get('role')||'owner';const user={uid:'synthetic-'+role,agencyId:'fixture',email:role==='superadmin'?'root@fixture.invalid':role+'@fixture.invalid',displayName:'Synthetic '+role,claims:{role:role==='superadmin'?'owner':role}};export const useAuth=()=>({user,loading:false,signOut:()=>{},hasPermission:()=>role!=='viewer'});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'synthetic-local'}});`,
 'next/navigation':`const params=new URLSearchParams(location.search);const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{}};export const useRouter=()=>router;export const useSearchParams=()=>params;export const usePathname=()=>'/'+(params.get('lang')||'en')+'/dashboard';`,
 'next/link':`import React from'react';export default function Link({children,prefetch,replace,scroll,...props}){return React.createElement('a',props,children)}`,
};
const entry=`import React from'react';import{createRoot}from'react-dom/client';import{SubscriptionProvider,useSubscription}from'@/providers/SubscriptionProvider';import{AccountWorkspace}from'@/components/layout/AccountWorkspace';import{SectionAccess}from'@/components/ui/SectionAccess';import Reports from'@/app/[locale]/(dashboard)/reports/page';import Accounting from'@/app/[locale]/(dashboard)/accounting/page';import{InvoiceDetailClient}from'@/components/invoices/InvoiceDetailClient';import{CreateDirectInvoiceModal}from'@/components/invoices/CreateDirectInvoiceModal';import{ProcessPaymentModal}from'@/components/bookings/ProcessPaymentModal';import{notifyDataChange}from'@/lib/data-refresh';const q=new URLSearchParams(location.search),kind=q.get('case'),locale=q.get('lang')||'en';window.refreshAccount=()=>notifyDataChange('/api/settings','PATCH');function Content(){const s=useSubscription();if(s.isLoading)return <p>Loading account</p>;return <AccountWorkspace><SectionAccess feature={kind==='reports'?'reports':kind==='accounting'?'accounting':'invoices'}><div data-ready>{kind==='reports'?<Reports params={{locale}}/>:kind==='accounting'?<Accounting params={{locale}}/>:kind==='detail'?<InvoiceDetailClient locale={locale} invoiceId="fixture"/>:kind==='payment'?<ProcessPaymentModal invoiceId="fixture" agencyId="fixture" remainingDueHalalas={750} onClose={()=>{}}/>:<CreateDirectInvoiceModal onClose={()=>{}} onSuccess={()=>{throw Error('No local posting expected')}}/>}</div></SectionAccess></AccountWorkspace>}createRoot(document.getElementById('root')).render(<SubscriptionProvider><Content/></SubscriptionProvider>);`;
const agency={id:'fixture',nameAr:'وكالة اصطناعية',nameEn:'Synthetic agency',plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01',isVatRegistered:true,vatRate:15};
const invoice={id:'fixture',invoiceNumber:'INV-SYNTHETIC',issueDate:'2026-12-29',type:'388',status:'partial',subtotalHalalas:1000,totalHalalas:1150,vatHalalas:150,paidHalalas:400,creditedHalalas:0,buyerNameAr:'عميل اصطناعي',buyerNameEn:'Synthetic customer',lines:[{description:'Synthetic line',quantity:1,unitPriceHalalas:1000,totalHalalas:1000,vatHalalas:150}],zatcaQr:null};
async function main(){
 await build({stdin:{contents:entry,resolveDir:source,sourcefile:'uat37-ui.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',define:{'process.env':JSON.stringify({NODE_ENV:'development'})},logLevel:'silent',plugins:[{name:'stubs',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(out+'/fixture.css','utf8');
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'))}const u=new URL(r.url,'http://local'),lang=u.searchParams.get('lang');s.end(`<html data-theme="${u.searchParams.get('theme')}" lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-4"></main><script src="/fixture.js"></script></body></html>`)});
 await new Promise(r=>server.listen(31367,'127.0.0.1',r));let browser;const results=[];
 try{browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 for(const lang of ['ar','en'])for(const theme of ['light','dark'])for(const width of [360,390,430,1363])for(const kind of ['reports','form','detail','accounting','payment']){
  const page=await browser.newPage({viewport:{width,height:1100}}),errors=[],requests=[];let big=false;page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),p=url.pathname;requests.push({p,method:request.method()});assert.equal(request.method(),'GET','No financial writes in UI matrix');let data;
   if(p==='/api/settings')data={agency,user:{role:'owner',permissions:null},overrides:[]};
   else if(p==='/api/reports/dashboard')data={monthly:[{month:12,rev:big?9999999999:438759,vat:61614,bookings:70,documents:50,revenue:1000,expenses:2838095,netIncome:big?-9999999999:-2837095}],typeMix:[],period:{from:'2026-01-01',to:'2026-12-29'}};
   else if(p.endsWith('/access'))data={allowed:true};
   else if(p==='/api/accounting/coa')data={accounts:[]};
   else if(p==='/api/accounting/journal')data={entries:[],pagination:{total:0,totalPages:0}};
   else if(p==='/api/invoices/fixture')data={invoice,zatcaConfiguredEnvironment:null};
   else if(p.endsWith('/supplier'))data={supplier:null};
   else if(p.endsWith('/payment-plan'))data={plan:null,installments:[]};
   else if(p==='/api/banking/accounts')data={accounts:[]};
   else if(p==='/api/invoices/customer-options')data={customers:[]};
   else if(p==='/api/accounting/vat-status')data={status:'ok',isVatRegistered:true};
   else throw Error('Unexpected local request: '+url.pathname);
   await route.fulfill({json:data});
  });
  try{
   await page.goto(`http://127.0.0.1:31367/?lang=${lang}&theme=${theme}&case=${kind}`);await page.locator('[data-ready]').waitFor({state:'attached'});
   if(kind==='reports')await page.locator('p.tabular-nums').first().waitFor();
   if(kind==='detail')await page.locator('thead').first().waitFor();
   if(kind==='form')await page.getByLabel(lang==='ar'?'وصف البند 1':'Description for line 1',{exact:true}).waitFor();
   if(kind==='payment')await page.locator('input[name="reference"]').waitFor();
   await page.waitForTimeout(80);
   const figures=await page.locator('p.tabular-nums').evaluateAll(nodes=>nodes.slice(0,4).map(node=>{const s=getComputedStyle(node),r=node.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(node);return{text:node.textContent,ellipsis:s.textOverflow==='ellipsis',overflow:node.scrollWidth>node.clientWidth+1,rect:r.toJSON(),textRects:[...range.getClientRects()].map(x=>x.toJSON())}}));
   if(kind==='reports'){
    assert.equal(figures.length,4);for(const f of figures){assert.ok(!f.ellipsis&&!f.overflow,JSON.stringify(f));assert.ok(f.textRects.every(r=>r.left>=f.rect.left-1&&r.right<=f.rect.right+1));}
    assert.ok(figures.some(f=>f.text.includes('28,370.95')&&f.text.includes('-')));assert.ok(figures.some(f=>f.text.includes('4,387.59')));assert.ok(figures.some(f=>f.text.includes('616.14')));
    big=true;await page.getByRole('button',{name:lang==='ar'?'السنة السابقة':'Previous year',exact:true}).first().click();await page.getByText(/99,999,999.99/).first().waitFor();
    const large=await page.locator('p.tabular-nums').evaluateAll(nodes=>nodes.filter(n=>n.textContent.includes('99,999,999.99')).map(n=>({text:n.textContent,overflow:n.scrollWidth>n.clientWidth+1,ellipsis:getComputedStyle(n).textOverflow==='ellipsis'})));assert.ok(large.length>=2);assert.ok(large.every(n=>!n.overflow&&!n.ellipsis));
   }
   const contrast=await page.evaluate(()=>{function rgb(value){return (value.match(/[\d.]+/g)||[]).slice(0,3).map(Number)}function lum(c){return c.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0)}return [...document.querySelectorAll('label, th, button.border-brand-600')].filter(n=>n.getBoundingClientRect().width&&n.textContent.trim()).map(n=>{let bg=n;while(bg&&getComputedStyle(bg).backgroundColor==='rgba(0, 0, 0, 0)')bg=bg.parentElement;const a=lum(rgb(getComputedStyle(n).color)),b=lum(rgb(bg?getComputedStyle(bg).backgroundColor:'rgb(255,255,255)'));return{text:n.textContent.trim().slice(0,50),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}})});
   assert.ok(contrast.every(c=>c.ratio>=4.5),JSON.stringify(contrast));
   if((kind==='form'||kind==='payment')&&width===390){const field=kind==='form'?page.getByLabel(lang==='ar'?'وصف البند 1':'Description for line 1',{exact:true}):page.locator('input[name="reference"]');await field.fill('SYNTHETIC-KEEP-37');await page.context().setOffline(true);await page.evaluate(()=>window.refreshAccount());await page.getByRole('alert').first().waitFor();await field.waitFor({state:'hidden'});await page.context().setOffline(false);await page.getByRole('button',{name:lang==='ar'?'استئناف':'Resume',exact:true}).click();assert.equal(await field.inputValue(),'SYNTHETIC-KEEP-37');assert.equal(requests.filter(r=>r.method!=='GET').length,0);}
   assert.deepEqual(errors,[]);assert.ok(await page.locator('[data-ready]').evaluate(n=>getComputedStyle(n).display==='block')); assert.equal(requests.filter(r=>r.p==='/api/agencies/my-features').length,0);
   await page.screenshot({path:out+`/${kind}-${lang}-${theme}-${width}.png`,fullPage:true});results.push({kind,lang,theme,width,PASS:true,figures,contrast,recoveryTested:['form','payment'].includes(kind)&&width===390});
  }catch(e){await page.screenshot({path:out+`/FAIL-${kind}-${lang}-${theme}-${width}.png`,fullPage:true});throw e}finally{await page.close()}
 }
 }finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({cases:results.length,passed:results.filter(x=>x.PASS).length}))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
