// The actual root auth guard, subscription provider and dashboard layout. All identities and APIs are synthetic.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),out=path.resolve(process.argv[2]||'/tmp/masarat-uat29-status');fs.mkdirSync(out,{recursive:true});
const req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json'));
const {build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const stubs={
 'next-intl':`export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'ar';export const useTranslations=()=>k=>k;`,
 'next/link':`import React from'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}`,
 'next/navigation':`const router={push:path=>window.fixtureRedirect=path,refresh:()=>{}};const params=new URLSearchParams(location.search);export const useRouter=()=>router;export const useSearchParams=()=>params;export const usePathname=()=>location.pathname;`,
 '@masarat/firebase':`import{useSyncExternalStore}from'react';let user={uid:'fixture',agencyId:'fixture-agency',email:'fixture@example.invalid',claims:{role:'owner'}};const listeners=new Set();const subscribe=f=>{listeners.add(f);return()=>listeners.delete(f)};async function signOut(){user=null;for(const f of listeners)f();window.fixtureSignedOut=true}export const useAuth=()=>({user:useSyncExternalStore(subscribe,()=>user),loading:false,signOut});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'fixture-local-token'}});`,
};
async function main(){
 await build({stdin:{contents:`import React,{useEffect}from'react';import{createRoot}from'react-dom/client';import{AuthProvider}from'@/providers/AuthProvider';import{ThemeProvider}from'@/providers/ThemeProvider';import Layout from'@/app/[locale]/(dashboard)/layout';import{apiFetch}from'@/lib/api-client';import{notifyDataChange}from'@/lib/data-refresh';function Private(){useEffect(()=>{window.fixturePrivateMounts=(window.fixturePrivateMounts||0)+1;void apiFetch('/api/bookings').catch(()=>{})},[]);return <p>PRIVATE BUSINESS FIXTURE</p>}window.fixtureRefresh=()=>notifyDataChange('/api/settings','PATCH');createRoot(document.getElementById('root')).render(<ThemeProvider><AuthProvider><Layout><Private/></Layout></AuthProvider></ThemeProvider>);`,resolveDir:source,sourcefile:'fixture.tsx',loader:'tsx'},outfile:out+'/fixture.js',define:{'process.env':'{}'},bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',logLevel:'silent',plugins:[{name:'synthetic-auth',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(process.env.UAT26_CSS||'/tmp/uat29.css','utf8');
 const server=http.createServer((request,response)=>{if(request.url==='/fixture.js'){response.setHeader('content-type','application/javascript');return response.end(fs.readFileSync(out+'/fixture.js'))}response.setHeader('content-type','text/html');response.end(`<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script src="/fixture.js"></script></body></html>`)});
 await new Promise(resolve=>server.listen(31360,'127.0.0.1',resolve));let browser;const results=[];
 try{browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 for(const locale of ['ar','en'])for(const width of [360,390,1280]){
  const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(8000);let state='suspended',businessRequests=0;const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{const p=new URL(route.request().url()).pathname;let data={};
   if(p==='/api/settings'){if(state==='suspended')return route.fulfill({status:403,json:{error:'حساب الوكالة موقوف أو انتهى اشتراكه — يرجى التواصل مع الدعم'}});data={agency:{nameAr:'وكالة وهمية',nameEn:'Fixture agency',subscriptionStatus:'active',plan:'active',subscriptionEndDate:'2099-01-01'},user:{role:'owner',permissions:null}}}
   if(p==='/api/agencies/my-features')data={overrides:[]};
   if(p==='/api/auth/account-status')data={agency:{nameAr:'وكالة وهمية',plan:'active',subscriptionStatus:'suspended',isActive:false}};
   if(p==='/api/service-types')data={serviceTypes:[]};
   if(p==='/api/notifications')data={notifications:[],unreadCount:0};
   if(p==='/api/bookings'){businessRequests++;data={bookings:[]};}
   return route.fulfill({status:200,json:data});
  });
  for(const route of ['dashboard','invoices','bookings/fixture']){
   state='suspended';businessRequests=0;await page.goto(`http://127.0.0.1:31360/${locale}/${route}?lang=${locale}`);
   const heading=page.getByRole('heading',{name:locale==='ar'?'تم إيقاف الوصول للنظام':'System Access Suspended',exact:true});await heading.waitFor().catch(async error=>{await page.screenshot({path:out+'/failure.png',fullPage:true});fs.writeFileSync(out+'/failure.html',await page.content());console.error(JSON.stringify({errors,body:await page.locator('body').innerText()}));throw error});
   assert.equal(await page.getByText('PRIVATE BUSINESS FIXTURE',{exact:true}).count(),0);assert.equal(businessRequests,0);
   const main=heading.locator('..').locator('..');assert.equal(await main.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(2, 6, 23)');
   assert.ok(await page.getByRole('button',{name:locale==='ar'?'تسجيل الخروج':'Sign out',exact:true}).isVisible());
   assert.ok(await page.getByRole('link',{name:'mohamed@masarat-erp.com',exact:true}).isVisible());
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   results.push({case:'fresh-suspension-direct-route',route,locale,width,passed:true});
  }
  await page.screenshot({path:`${out}/suspended-${locale}-${width}.png`,fullPage:true});
  state='active';await page.getByRole('button',{name:locale==='ar'?'إعادة التحقق من الحالة':'Check status again',exact:true}).click();await page.getByText('PRIVATE BUSINESS FIXTURE',{exact:true}).waitFor();
  state='suspended';await page.evaluate(()=>window.fixtureRefresh());await page.getByRole('heading',{name:locale==='ar'?'تم إيقاف الوصول للنظام':'System Access Suspended',exact:true}).waitFor();assert.equal(await page.getByText('PRIVATE BUSINESS FIXTURE',{exact:true}).count(),0);
  results.push({case:'existing-session-blocks-and-restores',locale,width,passed:true});
  await page.getByRole('button',{name:locale==='ar'?'تسجيل الخروج':'Sign out',exact:true}).click();await page.waitForFunction(()=>window.fixtureSignedOut&&/\/(ar|en)\/login$/.test(window.fixtureRedirect||''));
  results.push({case:'suspended-account-can-sign-out',locale,width,passed:true});assert.deepEqual(errors,[]);await page.close();
 }
 fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({checks:results.length,passed:true}));
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
