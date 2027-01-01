// Local component acceptance harness. Real subscription/permission components; synthetic GET responses only.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/workspace/uat37-fixes/requests');fs.mkdirSync(out,{recursive:true});
const messages={ar:JSON.parse(fs.readFileSync(source+'/messages/ar.json')),en:JSON.parse(fs.readFileSync(source+'/messages/en.json'))};
const stubs={
 'next-intl':`const messages=${JSON.stringify(messages)};export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';export const useTranslations=(ns='')=>(key,values={})=>{const value=(ns?ns+'.':'')+key;let result=value.split('.').reduce((v,k)=>v?.[k],messages[useLocale()])??key;for(const [k,v]of Object.entries(values))result=String(result).replace('{'+k+'}',String(v));return result;};`,
 '@masarat/firebase':`const role=new URLSearchParams(location.search).get('role')||'owner';const user={uid:'synthetic-'+role,agencyId:'fixture',email:role==='superadmin'?'root@fixture.invalid':role+'@fixture.invalid',displayName:'Synthetic '+role,claims:{role:role==='superadmin'?'owner':role}};export const useAuth=()=>({user,loading:false,signOut:()=>{},hasPermission:()=>role!=='viewer'});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'synthetic-local'}});`,
 'next/navigation':`const params=new URLSearchParams(location.search);const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{}};export const useRouter=()=>router;export const useSearchParams=()=>params;export const usePathname=()=>'/'+(params.get('lang')||'en')+'/dashboard';`,
 'next/link':`import React from'react';export default function Link({children,prefetch,replace,scroll,...props}){return React.createElement('a',props,children)}`,
};
const cp=require('node:child_process');
async function main(){
 const html='<html lang="en"><body><div id="root"></div><script src="/fixture.js"></script></body></html>';
 const server=http.createServer((r,s)=>r.url==='/fixture.js'?s.end(fs.readFileSync(out+'/fixture.js')):s.end(html));await new Promise(r=>server.listen(31368,'127.0.0.1',r));let browser;const results=[];
 try {browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 for(const baseline of [true,false]){
  const provider=baseline?cp.execFileSync('git',['show','a284596e:apps/web/src/providers/SubscriptionProvider.tsx'],{cwd:source,encoding:'utf8'}):fs.readFileSync(source+'/src/providers/SubscriptionProvider.tsx','utf8');
  stubs['@/providers/SubscriptionProvider']=provider;
  const entry=`import React from'react';import{createRoot}from'react-dom/client';import{SubscriptionProvider,useSubscription}from'@/providers/SubscriptionProvider';import{notifyDataChange}from'@/lib/data-refresh';window.refreshAccount=()=>notifyDataChange('/api/settings','PATCH');function View(){const s=useSubscription();return <p data-ready={!s.isLoading}>{String(s.canAccess('invoices'))}</p>}createRoot(document.getElementById('root')).render(<SubscriptionProvider><View/></SubscriptionProvider>);`;
  await build({stdin:{contents:entry,resolveDir:source,loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',define:{'process.env':JSON.stringify({NODE_ENV:'development'})},logLevel:'silent',plugins:[{name:'stubs',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
  const page=await browser.newPage();await page.clock.install({time:new Date("2026-12-29T00:00:00Z")});await page.clock.pauseAt(new Date("2026-12-29T00:00:01Z"));let failures=false;const requests=[];
  await page.route('**/api/**',async route=>{const p=new URL(route.request().url()).pathname;requests.push(p);return route.fulfill(failures?{status:503,json:{error:'synthetic temporary failure'}}:{json:p==='/api/agencies/my-features'?{overrides:[]}:{agency:{nameAr:'Synthetic',plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01'},user:{role:'owner',permissions:null},overrides:[]}})});
  await page.goto('http://127.0.0.1:31368/');await page.locator('[data-ready="true"]').waitFor();await new Promise(r=>setTimeout(r,200));const initial=requests.length;
  for(let i=0;i<10;i++){await page.clock.runFor(30000);await new Promise(r=>setTimeout(r,200))}
  const active=requests.length-initial;
  let start=requests.length;await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'))});for(let i=0;i<10;i++){await page.clock.runFor(30000);await new Promise(r=>setTimeout(r,200))}const hidden=requests.length-start;
  await page.evaluate(()=>Object.defineProperty(document,'hidden',{configurable:true,value:false}));start=requests.length;await page.evaluate(()=>{document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'))});await new Promise(r=>setTimeout(r,250));const resumeBurst=requests.length-start;
  failures=true;start=requests.length;await page.evaluate(()=>window.refreshAccount());await new Promise(r=>setTimeout(r,250));for(let i=0;i<10;i++){await page.clock.runFor(30000);await new Promise(r=>setTimeout(r,200))}const failing=requests.length-start;
  results.push({variant:baseline?'UAT36 source a284596e':'UAT37 candidate',scope:'local browser; synthetic responses; virtual five-minute windows; not Vercel CPU',initial,activeFiveMinutes:active,requestsPerActiveMinute:active/5,hiddenFiveMinutes:hidden,focusAndVisibilityBurst:resumeBurst,failedFiveMinutes:failing,paths:[...new Set(requests)]});await page.close();
 }
 assert.equal(results[0].activeFiveMinutes,20);assert.equal(results[1].activeFiveMinutes,10);assert.equal(results[1].hiddenFiveMinutes,0);assert.equal(results[1].focusAndVisibilityBurst,1);assert.ok(results[1].failedFiveMinutes<results[0].failedFiveMinutes);
 } finally {await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
