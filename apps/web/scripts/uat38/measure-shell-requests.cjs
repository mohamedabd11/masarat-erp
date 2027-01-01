// Local component acceptance harness. Real subscription/permission components; synthetic GET responses only.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/workspace/uat38-work/client-benchmark');fs.mkdirSync(out,{recursive:true});
const messages={ar:JSON.parse(fs.readFileSync(source+'/messages/ar.json')),en:JSON.parse(fs.readFileSync(source+'/messages/en.json'))};
const stubs={
 'next-intl':`const messages=${JSON.stringify(messages)};export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';export const useTranslations=(ns='')=>(key,values={})=>{const value=(ns?ns+'.':'')+key;let result=value.split('.').reduce((v,k)=>v?.[k],messages[useLocale()])??key;for(const [k,v]of Object.entries(values))result=String(result).replace('{'+k+'}',String(v));return result;};`,
 '@masarat/firebase':`const role=new URLSearchParams(location.search).get('role')||'owner';const user={uid:'synthetic-'+role,agencyId:'fixture',email:role==='superadmin'?'root@fixture.invalid':role+'@fixture.invalid',displayName:'Synthetic '+role,claims:{role:role==='superadmin'?'owner':role}};export const useAuth=()=>({user,loading:false,signOut:()=>{},hasPermission:()=>role!=='viewer'});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'synthetic-local'}});`,
 'next/navigation':`const params=new URLSearchParams(location.search);const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{}};export const useRouter=()=>router;export const useSearchParams=()=>params;export const usePathname=()=>'/'+(params.get('lang')||'en')+'/dashboard';`,
 'next/link':`import React from'react';export default function Link({children,prefetch,replace,scroll,...props}){return React.createElement('a',props,children)}`,
};
const cp=require('node:child_process');
const baselinePaths={
 '@/providers/AuthProvider':'apps/web/src/providers/AuthProvider.tsx',
 '@/components/layout/Sidebar':'apps/web/src/components/layout/Sidebar.tsx',
 '@/components/layout/NotificationBell':'apps/web/src/components/layout/NotificationBell.tsx',
 '@/hooks/useNotifications':'apps/web/src/hooks/useNotifications.ts',
};
stubs['@masarat/firebase']=`export const useAuth=()=>({user:window.fixture.user,loading:false,signOut:async()=>{window.fixture.user=null},hasPermission:()=>true});export const getApp=()=>({});`;
stubs['next-intl']=stubs['next-intl'].replace("new URLSearchParams(location.search).get('lang')||'en'","window.fixture?.locale||'en'");
stubs['next/navigation']=`const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{}};export const useRouter=()=>router;export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>window.fixture.path;`;
const entry=`import React,{useState}from'react';import{createRoot}from'react-dom/client';import{AuthProvider}from'@/providers/AuthProvider';import DashboardLayout from'@/app/[locale]/(dashboard)/layout';import{ThemeProvider}from'@/providers/ThemeProvider';import{notifyDataChange}from'@/lib/data-refresh';window.fixture={locale:'en',path:'/en/dashboard',user:{uid:'synthetic-A',agencyId:'agency-A',email:'fixture@example.invalid',displayName:'Synthetic',claims:{role:'owner',auth_time:1}}};function App(){const[,redraw]=useState(0);window.fixtureChange=(change)=>{Object.assign(window.fixture,change);redraw(x=>x+1)};window.invalidate=()=>notifyDataChange('/api/settings','PATCH');return <ThemeProvider><AuthProvider key={window.fixture.locale}><DashboardLayout><p data-ready>Local synthetic shell</p></DashboardLayout></AuthProvider></ThemeProvider>}createRoot(document.getElementById('root')).render(<App/>);`;
async function main(){
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'))}s.end('<html lang="en"><body><div id="root"></div><script src="/fixture.js"></script></body></html>')});await new Promise(r=>server.listen(31369,'127.0.0.1',r));let browser;const results=[];
 const drain=()=>new Promise(r=>setTimeout(r,160));
 try{browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 for(const baseline of [true,false]){
  const localStubs={...stubs};if(baseline)for(const[key,file]of Object.entries(baselinePaths))localStubs[key]=cp.execFileSync('git',['show','dc1d57b:'+file],{cwd:source,encoding:'utf8'});
  await build({stdin:{contents:entry,resolveDir:source,sourcefile:'uat38-shell.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',define:{'process.env':JSON.stringify({NODE_ENV:'development'})},logLevel:'silent',plugins:[{name:'synthetic',setup(b){b.onResolve({filter:/.*/},a=>localStubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:localStubs[a.path],loader:'tsx',resolveDir:source}));}}]});
  const page=await browser.newPage();await page.clock.install({time:new Date('2026-12-29T00:00:00Z')});await page.clock.pauseAt(new Date('2026-12-29T00:00:01Z'));const calls=[],failures=[];let suspended=false;page.on('pageerror',e=>failures.push(e.message));
  await page.route('**/api/**',async route=>{const request=route.request(),u=new URL(request.url()),p=u.pathname;assert.ok(request.method()==='GET'||(request.method()==='POST'&&p==='/api/auth/sync'),'No financial POST permitted');const user=await page.evaluate(()=>window.fixture.user);let data,status=200;
   if(p==='/api/settings'&&suspended){status=403;data={error:'حساب الوكالة موقوف أو انتهى اشتراكه — يرجى التواصل مع الدعم'}}
   else if(p==='/api/settings')data={agency:{nameAr:'Synthetic',nameEn:'Synthetic',plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01',enabledModules:null,maxUsers:5},user:{role:user?.claims.role??'owner',permissions:null},overrides:[]};
   else if(p==='/api/auth/account-status')data={agency:{nameAr:'Synthetic',plan:'active',subscriptionStatus:suspended?'suspended':'active'}};
   else if(p==='/api/auth/sync')data={synced:true,agencyCreated:false,userCreated:false};
   else if(p==='/api/service-types')data={serviceTypes:[{id:'service-'+user?.agencyId,nameAr:'Synthetic '+user?.agencyId,nameEn:'Synthetic '+user?.agencyId,icon:'layers',isActive:true}]};
   else if(p==='/api/notifications')data={notifications:[]};
   else throw Error('Unplanned local API '+p);
   calls.push({path:p,method:request.method(),status,agency:user?.agencyId});await route.fulfill({json:data,status});
  });
  const totals=()=>{const counts={};for(const c of calls)counts[c.path]=(counts[c.path]??0)+1;return counts};const delta=(start)=>{const all=totals();return Object.fromEntries(Object.entries(all).map(([k,v])=>[k,v-(start[k]??0)]))};
  const phases={};await page.goto('http://127.0.0.1:31369/');await page.locator('[data-ready]').waitFor();await drain();phases.initial=totals();const start=totals();
  for(let i=0;i<10;i++){await page.clock.runFor(30000);await drain()}phases.idle5Minutes=delta(start);
  for(let i=0;i<20;i++){await page.clock.runFor(30000);await drain()}phases.idle15Minutes=delta(start);
  let prior=totals();for(let i=0;i<12;i++){await page.clock.runFor(5000);await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'))});await drain()}phases.focusStormOneMinute=delta(prior);
  prior=totals();await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'))});for(let i=0;i<10;i++){await page.clock.runFor(30000);await drain()}phases.hidden5Minutes=delta(prior);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'))});await drain();
  prior=totals();await page.evaluate(()=>window.fixtureChange({path:'/en/reports'}));await drain();await page.evaluate(()=>window.fixtureChange({path:'/en/invoices'}));await drain();phases.sameLocaleNavigation=delta(prior);
  prior=totals();await page.evaluate(()=>window.fixtureChange({locale:'ar',path:'/ar/reports'}));await drain();phases.sameDocumentLocaleRemount=delta(prior);
  prior=totals();suspended=true;await page.evaluate(()=>window.invalidate());await drain();assert.equal(await page.locator('[data-ready]').count(),0);suspended=false;await page.evaluate(()=>window.invalidate());await page.locator('[data-ready]').waitFor();await drain();phases.stopAndResume=delta(prior);
  prior=totals();await page.evaluate(()=>window.fixtureChange({user:{uid:'synthetic-B',agencyId:'agency-B',email:'second@example.invalid',displayName:'Synthetic B',claims:{role:'owner',auth_time:2}}}));await drain();assert.ok(!(await page.locator('body').innerText()).includes('Synthetic agency-A'));phases.switchAgency=delta(prior);
  assert.deepEqual(failures,[]);results.push({variant:baseline?'UAT37 dc1d57b':'UAT38 candidate',scope:'local browser; real app shell; API responses synthetic; virtual idle windows; no Vercel load or CPU measurement',phases,failures,financialWrites:0});await page.close();
  // Fresh browser documents never share a completion marker or private state.
  const tabs=[];for(let i=0;i<2;i++){const tab=await browser.newPage();const tabCalls=[];await tab.route('**/api/**',async route=>{const p=new URL(route.request().url()).pathname;tabCalls.push(p);const data=p==='/api/auth/sync'?{synced:true}:p==='/api/service-types'?{serviceTypes:[]}:p==='/api/notifications'?{notifications:[]}:{agency:{nameAr:'Synthetic',plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01'},user:{role:'owner',permissions:null},overrides:[]};await route.fulfill({json:data})});await tab.goto('http://127.0.0.1:31369/');await tab.locator('[data-ready]').waitFor();await drain();tabs.push(tabCalls);await tab.close()}results.at(-1).freshTabRequests=tabs;
 }
 const before=results[0].phases,after=results[1].phases;assert.equal(before.idle15Minutes['/api/settings'],after.idle15Minutes['/api/settings']);assert.equal(after.sameDocumentLocaleRemount['/api/auth/sync'],0);assert.ok(after.focusStormOneMinute['/api/service-types']<before.focusStormOneMinute['/api/service-types']);assert.ok(after.focusStormOneMinute['/api/notifications']<before.focusStormOneMinute['/api/notifications']);
 }finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
