// Local component regression fixture. All auth and API data is synthetic.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),out=path.resolve(process.argv[2]||'/tmp/masarat-uat12-ui');
fs.mkdirSync(out,{recursive:true});
const req=createRequire(source+'/package.json'),vitestReq=createRequire(req.resolve('vitest/package.json'));
const {build}=createRequire(vitestReq.resolve('vite/package.json'))('esbuild');
const {chromium}=req('@playwright/test');
const stubs={
 'next-intl':`export const useLocale=()=> 'ar'; export const useTranslations=()=>k=>k;`,
 'next/navigation':`const query=new URLSearchParams(location.search);const router={push:()=>{},replace:()=>{},refresh:()=>{}};export const useSearchParams=()=>query;export const usePathname=()=>'/ar/settings';export const useRouter=()=>router;`,
 'next/link':`import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}`,
 'next/image':`import React from 'react';export default function Image(props){return <img {...props}/>}`,
 '@masarat/firebase':`const user={uid:'fixture-owner',agencyId:'fixture-agency',nameAr:'اختبار الواجهة',claims:{role:'owner'}};export const useAuth=()=>({user,loading:false});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'local-fixture'}});export const updatePassword=async()=>{};export const EmailAuthProvider={credential:()=>({})};export const reauthenticateWithCredential=async()=>{};`,
 '@/lib/confirm-delivery':`export const confirmDelivery=async()=>{};export const deliveryFetch=(...args)=>fetch(...args);`,
 '@/providers/SubscriptionProvider':`export const useSubscription=()=>({canAccess:()=>true,moduleEnabled:()=>true,isLoading:false,status:'active',agencyName:'وكالة الاختبار',maxUsers:5,daysRemaining:10});`,
};
const accessPath='/api/agencies/zatca/developer-access',statusPath='/api/agencies/zatca/status',docsPath='/api/agencies/zatca/developer-documents';
const doc={id:'00000000-0000-4000-8000-000000000009',number:'DEV-000009',kind:'b2b',vatNumber:'399999999900003',createdAt:'2026-12-21T09:00:00Z',result:{status:'submitted',upstreamStatus:'CLEARED',messages:[]}};
const profile={status:'production',errorMessage:null,hasCertificate:true,certificateExpiry:'2027-12-20T00:00:00Z',onboardedAt:'2026-12-21T09:00:00Z'};
async function main(){
 await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Settings from '@/app/[locale]/(dashboard)/settings/page';createRoot(document.getElementById('root')).render(<Settings/>);`,resolveDir:source,sourcefile:'uat12-fixture.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',logLevel:'silent',plugins:[{name:'isolated',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const cssDir=source+'/.next/static/css';
 const cssFiles=fs.existsSync(cssDir)?fs.readdirSync(cssDir).filter(n=>n.endsWith('.css')):[];
 const css=cssFiles.length?cssFiles.map(n=>fs.readFileSync(cssDir+'/'+n,'utf8')).join('\n'):'body{font-family:Arial,sans-serif;margin:24px}section{border:1px solid #ddd;padding:20px}button{margin:4px;padding:8px}';
 const server=http.createServer((request,response)=>{if(request.url==='/fixture.js'){response.setHeader('Content-Type','application/javascript');return response.end(fs.readFileSync(out+'/fixture.js'));}response.setHeader('Content-Type','text/html');response.end('<html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>'+css+'</style></head><body><main id="root"></main><script src="/fixture.js"></script></body></html>');});
 await new Promise(resolve=>server.listen(31350,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 const results=[];let page,calls;
 async function run(name,fn){page=await browser.newPage({viewport:{width:1280,height:1100}});page.setDefaultTimeout(8000);calls=[];const errors=[];page.on('pageerror',e=>errors.push(e.message));try{await fn();assert.deepEqual(errors,[]);results.push({name,passed:true});console.log('PASS',name);}catch(e){await page.screenshot({path:out+'/failure.png',fullPage:true});fs.writeFileSync(out+'/failure.txt',await page.locator('body').innerText());throw e;}finally{await page.close();}}
 async function mock(options={}){await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),p=url.pathname;calls.push({p,method:request.method()});let data,status=200;
 if(p===accessPath){if(options.accessError){status=503;data={error:'تعذر التحقق من الإتاحة مؤقتاً'};}else data=options.access||{available:true,reason:'available',agencyId:'fixture-agency'};}
 else if(p===statusPath){if(url.searchParams.get('environment')==='developer'){if(options.profileError){status=503;data={error:'تعذر تحميل ملف المطورين'};}else data=profile;}else if(options.simulationError){status=503;data={error:'تعذر تحميل حالة المحاكاة'};}else data={status:'not_started',environment:'simulation',isVatRegistered:true,hasCertificate:false,enabledProduction:false,vatNumber:null};}
 else if(p===docsPath){if(request.method()==='POST'){const payload=request.postDataJSON();const index=calls.filter(x=>x.p===docsPath&&x.method==='POST').length;const id='00000000-0000-4000-8000-'+String(index).padStart(12,'0');data={document:{...doc,id,number:'DEV-NEW-'+index,kind:payload.kind,result:payload.invalidAddress?{status:'rejected',messages:[{level:'error',code:'XSD_ZATCA_INVALID',message:'عنوان الاختبار غير صالح'}]}:{status:'submitted',upstreamStatus:payload.kind==='b2c'?'REPORTED':'CLEARED',messages:[]}}};}else data={documents:[doc]};}
 else if(p==='/api/settings'){if(options.settingsError){status=503;data={error:'تعذر تحميل الإعدادات العامة'};}else data={agency:{nameAr:'وكالة الاختبار',isVatRegistered:true,vatRate:15,developerZatcaAvailable:false,enabledModules:null},users:[]};}
 else data={providers:[],users:[],serviceTypes:[]};
 await route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
 });}
 const panel=()=>page.getByTestId('zatca-developer-panel');
 const open=()=>page.goto('http://127.0.0.1:31350/?tab=zatca');
 try{
 await run('stale general settings flag cannot hide enabled developer profile or saved UUID',async()=>{await mock();await open();await panel().getByText('بيئة المطورين جاهزة لإرسال مستندات الاختبار',{exact:true}).waitFor();await panel().getByText(doc.id,{exact:true}).waitFor();assert((await panel().innerText()).includes('CLEARED'));assert((await panel().innerText()).includes('شهادة توقيع المطورين محفوظة'));await page.screenshot({path:out+'/enabled.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert(await panel().isVisible());const box=await panel().boundingBox();assert(box.width<=390);await page.screenshot({path:out+'/enabled-mobile.png',fullPage:true});});
 await run('general settings failure cannot hide the independently loaded developer panel',async()=>{await mock({settingsError:true});await open();await panel().getByText(doc.id,{exact:true}).waitFor();assert(await page.getByRole('button',{name:'الفوترة الإلكترونية',exact:true}).count());});
 await run('an unlisted agency sees the reason without requests for protected developer data',async()=>{await mock({access:{available:false,reason:'agency_not_allowed',agencyId:'fixture-agency'}});await open();await panel().getByText(/لم تُفعّل بيئة المطورين لهذه الوكالة/).waitFor();assert.equal(calls.filter(c=>c.p===docsPath).length,0);assert.equal(await panel().getByRole('button',{name:'فاتورة قياسية B2B',exact:true}).count(),0);await page.screenshot({path:out+'/agency-blocked.png',fullPage:true});});
 await run('wrong deployment environment is explained without enabling submission',async()=>{await mock({access:{available:false,reason:'preview_required',agencyId:'fixture-agency'}});await open();await panel().getByText(/هذه النسخة غير مهيأة لها/).waitFor();assert.equal(calls.filter(c=>c.p===docsPath).length,0);});
 await run('eligibility failure is visible and refresh restores the actual saved results',async()=>{const options={accessError:true};await mock(options);await open();await panel().getByRole('alert').waitFor();options.accessError=false;await panel().getByRole('button',{name:'إعادة تحميل بيانات المطورين'}).click();await panel().getByText(doc.id,{exact:true}).waitFor();});
 await run('profile failure does not masquerade as unregistered or ready',async()=>{await mock({profileError:true});await open();await panel().getByRole('alert').waitFor();assert.equal(await panel().getByRole('button',{name:'فاتورة قياسية B2B',exact:true}).count(),0);});
 await run('regular status failure is explicit and does not open an onboarding form',async()=>{await mock({simulationError:true});await open();await page.getByText(/تعذر تحميل حالة المحاكاة والإنتاج:/).waitFor();await panel().getByText(doc.id,{exact:true}).waitFor();assert.equal(await page.locator('input[placeholder="000000"]').count(),0);});
 await run('all four UI actions display a synthetic response with UUID, state and rejection reason',async()=>{await mock();await open();await panel().getByText(doc.id,{exact:true}).waitFor();for(const [index,name] of ['فاتورة مبسطة B2C','فاتورة قياسية B2B','إشعار دائن','اختبار رفض عنوان خاطئ'].entries()){await panel().getByRole('button',{name,exact:true}).click();await panel().getByText('DEV-NEW-'+(index+1),{exact:false}).waitFor();await panel().getByText('00000000-0000-4000-8000-'+String(index+1).padStart(12,'0'),{exact:true}).waitFor();}assert((await panel().innerText()).includes('REPORTED'));assert((await panel().innerText()).includes('XSD_ZATCA_INVALID'));await page.screenshot({path:out+'/results.png',fullPage:true});});
 }finally{fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));await browser.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
