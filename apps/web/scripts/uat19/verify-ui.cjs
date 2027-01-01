// UAT-18 booking/invoice state regression fixture. All auth and API data is synthetic.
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
// Only unrelated detail sections are omitted; invoice creation, parent state,
// cancellation dialog, API client and hooks are the actual application code.
for(const [module,name] of [['BookingPassengersSection','BookingPassengersSection'],['BookingMessagesSection','BookingMessagesSection'],['BookingLinesSection','BookingLinesSection'],['BookingPaymentPlanSection','BookingPaymentPlanSection']])stubs['./'+module]=`export function ${name}(){return null}`;
stubs['@/components/ui/DocumentsSection']='export function DocumentsSection(){return null}';
const fresh=()=>({id:'b1',agencyId:'fixture-agency',bookingNumber:'BK-NEW',serviceType:'hotel',status:'confirmed',hasInvoice:false,invoiceIds:[],paidHalalas:0,totalPriceHalalas:11500,costPriceHalalas:5000,customerName:{ar:'عميل اختبار',en:'Test'},createdAt:'2026-12-21',pricing:{vatAmount:1500},details:{}});
async function main(){
 await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{BookingDetailClient}from '@/components/bookings/BookingDetailClient';createRoot(document.getElementById('root')).render(<BookingDetailClient bookingId="b1" locale="ar"/>);`,resolveDir:source,sourcefile:'uat19-fixture.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',logLevel:'silent',plugins:[{name:'isolated',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const cssDir=source+'/.next/static/css',css=fs.existsSync(cssDir)?fs.readdirSync(cssDir).filter(x=>x.endsWith('.css')).map(x=>fs.readFileSync(cssDir+'/'+x,'utf8')).join('\n'):'';
 const server=http.createServer((req,res)=>{if(req.url==='/fixture.js'){res.setHeader('Content-Type','application/javascript');return res.end(fs.readFileSync(out+'/fixture.js'));}res.setHeader('Content-Type','text/html');res.end('<html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>'+css+'</style></head><body><main id="root"></main><script src="/fixture.js"></script></body></html>');});await new Promise(r=>server.listen(31352,'127.0.0.1',r));
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});const results=[];
 async function run(name,fn){const page=await browser.newPage({viewport:{width:1280,height:1100}});page.setDefaultTimeout(8000);const errors=[],calls=[];page.on('pageerror',e=>errors.push(e.message));const state={booking:fresh(),failInvoice:false,denyCancel:false,bookingReads:0};
 await page.route('**/api/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;calls.push({path,method:req.method()});let status=200,data={};
 if(path==='/api/bookings/b1'){
  if(req.method()==='PATCH'){
   if(state.denyCancel){status=403;data={error:'ليس لديك صلاحية الإلغاء'};}
   else if(state.booking.hasInvoice){status=422;data={code:'BOOKING_INVOICED',error:'لا يمكن إلغاء حجز مفوتر مباشرة. افتح الفاتورة لإصدار إشعار دائن أو معالجة الاسترداد.'};}
   else{state.booking.status='cancelled';data={success:true};}
  }else{state.bookingReads++;data={booking:state.booking};}
 }else if(path==='/api/invoices/create'){
  if(state.failInvoice){status=422;data={error:'تعذر إصدار فاتورة الاختبار'};}
  else{state.booking={...state.booking,status:'completed',hasInvoice:true,invoiceIds:['invoice-new'],invoiceNumber:'INV-NEW'};data={success:true,invoiceId:'invoice-new',invoiceNumber:'INV-NEW'};}
 }else if(path==='/api/settings')data={agency:{isVatRegistered:true}};
 else data={payments:[]};await route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
 });
 try{await page.goto('http://127.0.0.1:31352/');await page.getByRole('button',{name:'إلغاء الحجز',exact:true}).waitFor();await fn(page,state,calls);assert.deepEqual(errors,[]);results.push({name,passed:true});console.log('PASS',name);}catch(e){await page.screenshot({path:out+'/failure.png',fullPage:true});fs.writeFileSync(out+'/failure.txt',await page.locator('body').innerText());throw e;}finally{await page.close();}}
 const guide=p=>p.getByText('لإلغاء حجز مفوتر، افتح الفاتورة لإصدار إشعار دائن أو معالجة الاسترداد.',{exact:true});
 async function cancel(page){await page.getByRole('button',{name:'إلغاء الحجز',exact:true}).click();await page.getByRole('textbox',{name:'سبب الإلغاء'}).fill('إعادة اختبار إلغاء الحجز');await page.getByRole('button',{name:'تأكيد الإلغاء',exact:true}).click();}
 try{
 await run('declining invoice confirmation never issues a document',async(page,state,calls)=>{page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'إصدار فاتورة ضريبية',exact:true}).click();assert.equal(calls.filter(c=>c.path==='/api/invoices/create'&&c.method==='POST').length,0);assert.equal(await page.getByRole('button',{name:'إلغاء الحجز',exact:true}).count(),1);});
 await run('issuing an invoice updates the whole detail page without reload or a booking refetch',async(page,state,calls)=>{page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'إصدار فاتورة ضريبية',exact:true}).click();await guide(page).waitFor();assert.equal(await page.getByRole('button',{name:'إلغاء الحجز',exact:true}).count(),0);assert.equal(await page.getByRole('link',{name:'الإشعار الدائن والاسترداد من الفاتورة',exact:true}).getAttribute('href'),'/ar/invoices/invoice-new');assert.equal(state.bookingReads,1);assert.equal(calls.filter(c=>c.path==='/api/bookings/b1'&&c.method==='PATCH').length,0);await page.screenshot({path:out+'/invoice-created.png',fullPage:true});});
 await run('a failed invoice leaves the unbilled booking cancellable',async(page,state)=>{state.failInvoice=true;page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'إصدار فاتورة ضريبية',exact:true}).click();await page.getByText('تعذر إصدار فاتورة الاختبار',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'إلغاء الحجز',exact:true}).count(),1);assert.equal(await guide(page).count(),0);});
 await run('an invoice issued in another tab closes stale cancellation and refreshes invoice guidance',async(page,state)=>{state.booking={...state.booking,status:'completed',hasInvoice:true,invoiceIds:['invoice-other']};await cancel(page);await guide(page).waitFor();await page.getByRole('link',{name:'الإشعار الدائن والاسترداد من الفاتورة',exact:true}).waitFor();assert.equal(await page.getByRole('dialog').count(),0);assert.equal(await page.getByRole('button',{name:'إلغاء الحجز',exact:true}).count(),0);assert.equal(await page.getByText('تعذّر تسجيل الإلغاء',{exact:true}).count(),0);assert.equal(state.booking.status,'completed');assert.equal(state.bookingReads,2);});
 await run('unrelated cancellation errors remain visible',async(page,state)=>{state.denyCancel=true;await cancel(page);await page.getByRole('alert').getByText('ليس لديك صلاحية الإلغاء',{exact:true}).waitFor();assert.equal(await guide(page).count(),0);assert.equal(state.booking.hasInvoice,false);});
 await run('a genuinely unbilled booking still cancels normally',async(page,state)=>{await cancel(page);await page.getByText('تم إلغاء الحجز',{exact:true}).waitFor();assert.equal(state.booking.status,'cancelled');assert.equal(await page.getByRole('dialog').count(),0);assert.equal(await guide(page).count(),0);});
 }finally{fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));await browser.close();await new Promise(r=>server.close(r));}
}
main().catch(e=>{console.error(e);process.exitCode=1});
