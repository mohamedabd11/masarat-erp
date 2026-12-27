// Actual components; synthetic auth/API fixtures only. No preview writes or real accounts.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vreq=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vreq.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/tmp/masarat-uat31-ui');fs.mkdirSync(out,{recursive:true});
const stubs={
 'next-intl':`export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';export const useTranslations=()=>k=>k;`,
 'next/link':`import React from 'react';export default function Link({children,...p}){return <a {...p}>{children}</a>}`,
 'next/navigation':`export const useRouter=()=>({push:p=>window.fixtureNavigated=p,refresh:()=>{},back:()=>{}});`,
 '@masarat/firebase':`const user={uid:'fixture',agencyId:'fixture',claims:{role:new URLSearchParams(location.search).get('role')||'owner'}};export const useAuth=()=>({user,loading:false});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'local-fixture'}});`,
 '@/providers/SubscriptionProvider':`export const useSubscription=()=>({canAccess:()=>true,isLoading:false});`,
};
async function main(){
 await build({stdin:{contents:`import React from'react';import{createRoot}from'react-dom/client';import{CustomersClient}from'@/components/customers/CustomersClient';import NewCustomer from'@/app/[locale]/(dashboard)/customers/new/page';import CustomerDetail from'@/app/[locale]/(dashboard)/customers/[id]/page';import{InvoiceDetailClient}from'@/components/invoices/InvoiceDetailClient';import{BookingPaymentPlanSection}from'@/components/bookings/BookingPaymentPlanSection';import PrintInvoice from'@/app/[locale]/(dashboard)/invoices/[id]/print/page';import{CustomerOpeningSection}from'@/components/customers/CustomerOpeningSection';const locale=new URLSearchParams(location.search).get('lang')||'en';createRoot(document.getElementById('root')).render(location.pathname==='/customer-detail'?<CustomerDetail params={{locale,id:'fixture'}}/>:location.pathname==='/invoice-detail'?<InvoiceDetailClient invoiceId="fixture" locale={locale}/>:location.pathname==='/cancelled-booking'?<BookingPaymentPlanSection bookingId="fixture" bookingNumber="BK-FIXTURE" hasInvoice locale={locale} isCancelled totalHalalas={1000} paidHalalas={0}/>:location.pathname==='/print'?<PrintInvoice params={{locale,id:'fixture'}}/>:location.pathname==='/new'?<NewCustomer/>:location.pathname==='/opening'?<CustomerOpeningSection customerId="fixture" isAr={locale==='ar'} onChanged={()=>{window.fixtureChanged=true}}/>:<CustomersClient locale={locale}/>);`,resolveDir:source,sourcefile:'uat31-fixture.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',logLevel:'silent',plugins:[{name:'isolated',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(process.env.UAT31_CSS||'/tmp/uat31.css','utf8');
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'));}const lang=new URL(r.url,'http://local').searchParams.get('lang')||'en';s.setHeader('content-type','text/html');s.end(`<html lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-3"></main><script src="/fixture.js"></script></body></html>`)});
 await new Promise(resolve=>server.listen(31363,'127.0.0.1',resolve));let browser;const results=[];
 try{browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 for(const locale of ['ar','en'])for(const width of [360,390,1280]){
  const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(8000);const errors=[];let creates=[],postings=[],failMore=true,openingBalance=0,openingVersion='2026-01-01T00:00:00.000Z',openingEntries=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
   const r=route.request(),u=new URL(r.url()),p=u.pathname;let data={};
   if(p==='/api/customers'){
    if(r.method()==='POST'){creates.push(JSON.parse(r.postData()));data={id:'created'};}
    else{let rows=Array.from({length:53},(_,i)=>({id:'customer-'+i,nameAr:'عميل '+i,nameEn:'Customer '+i,isActive:true,bookingCount:i===52?1:0,totalSpentHalalas:i===52?1234:0}));const q=u.searchParams.get('q');if(q)rows=rows.filter(c=>(c.nameAr+' '+c.nameEn).includes(q));if(u.searchParams.get('sort')==='spent')rows.sort((a,b)=>b.totalSpentHalalas-a.totalSpentHalalas);const n=Number(u.searchParams.get('page')||1);if(n===2&&failMore){failMore=false;return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic transient error'})});}data={customers:rows.slice((n-1)*50,n*50),pagination:{page:n,total:rows.length,totalPages:Math.ceil(rows.length/50)},summary:{total:rows.length,active:rows.length,totalSpentHalalas:rows.some(c=>c.id==='customer-52')?1234:0,averageSpentHalalas:rows.some(c=>c.id==='customer-52')?1234/rows.length:0}};}
   }
   if(p==='/api/accounting/coa')data={accounts:[{id:'equity',code:'3200',nameAr:'حقوق معتمدة',nameEn:'Approved equity',type:'equity',isActive:true,allowDirectEntry:true},{id:'wrong',code:'5000',nameAr:'مصروف',type:'expense',isActive:true,allowDirectEntry:true}]};
   if(p==='/api/customers/fixture/opening'){
    if(r.method()==='POST'){const body=JSON.parse(r.postData());postings.push(body);openingBalance=body.action==='reverse'?0:body.amountHalalas;openingVersion='2026-01-02T00:00:00.000Z';openingEntries.push({id:'opening-entry',entryNumber:'JE-OPEN',date:body.date,reference:body.reference,source:'customer_opening',sourceId:'fixture',debitHalalas:openingBalance,creditHalalas:0});data={success:true,entryNumber:'JE-OPEN'};}
    else data={customer:{openingBalanceHalalas:openingBalance,updatedAt:openingVersion},entries:openingEntries};
   }
   if(p==='/api/customers/fixture')data={customer:{id:'fixture',nameAr:'عميل اصطناعي',nameEn:'Synthetic profile',isActive:true,createdAt:'2026-01-01',updatedAt:'2026-01-01T00:00:00.000Z',openingBalanceHalalas:0},statement:{totalInvoiced:241550,totalPaid:0,outstanding:241550,openingBalanceHalalas:0,netBalanceHalalas:241550,refundableCreditHalalas:0,unappliedReceiptHalalas:0},recentInvoices:[],recentPayments:[],recentReceipts:[],openingEntries:[]};
   if(p==='/api/bookings')data={bookings:Array.from({length:16},(_,i)=>({id:'bk'+i,bookingNumber:'BK-'+i,serviceType:'other',status:i<4?'cancelled':'confirmed',totalPriceHalalas:i===4?224500:0,paidHalalas:0,createdAt:'2026-01-01'})),pagination:{total:16}};
   if(p.endsWith('/payment-plan'))data={plan:null,installments:[]};
   if(p==='/api/invoices/fixture/supplier')data={supplier:null};
   if(p==='/api/settings')data={agency:{nameAr:'وكالة اصطناعية',nameEn:'Synthetic agency',isVatRegistered:['partial','credit','long'].includes(new URL(page.url()).searchParams.get('case'))}};
   if(p==='/api/invoices/fixture'){
    const kind=new URL(page.url()).searchParams.get('case'),paid=kind==='paid',credit=kind==='credit',long=kind==='long';
    data={invoice:{id:'fixture',invoiceNumber:'INV-SYNTHETIC-'+kind,issueDate:'2026-01-01',type:paid?'380':credit?'381':'388',status:paid?'paid':credit?'issued':'partial',totalHalalas:paid?12000:long?69000:1150,subtotalHalalas:paid?12000:long?60000:1000,vatHalalas:paid?0:long?9000:150,paidHalalas:paid?12000:credit?0:400,creditedHalalas:0,isEInvoice:!paid,buyerNameAr:'مشترٍ وهمي',buyerNameEn:'Synthetic buyer',items:Array.from({length:long?60:1},(_,i)=>({description:'Synthetic service '+(i+1),quantity:1,unitPriceHalalas:paid?12000:1000,vatHalalas:paid?0:150,totalHalalas:paid?12000:1150}))}};
   }
   if(p==='/api/invoices/fixture'&&['credit-before','credit-after','credited','refunded','cancelled','draft','open'].includes(new URL(page.url()).searchParams.get('case'))){
    const kind=new URL(page.url()).searchParams.get('case'),credited=['credit-before','credit-after','credited','refunded'].includes(kind),cash=['credit-before','credited'].includes(kind)?400:0;
    data={invoice:{id:'fixture',bookingId:null,invoiceNumber:'INV-SYNTHETIC-'+kind,type:'380',status:kind==='cancelled'?'cancelled':kind==='draft'?'draft':kind==='open'?'issued':kind==='refunded'?'refunded':'credit_noted',totalHalalas:1000,subtotalHalalas:1000,vatHalalas:0,paidHalalas:cash,creditedHalalas:credited?1000:0,issueDate:'2026-01-01',createdAt:'2026-01-01',buyerNameAr:'مشترٍ وهمي',buyerNameEn:'Synthetic buyer',items:[]}};
   }
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  try{
   const base='http://127.0.0.1:31363',suffix='?lang='+locale;
   await page.goto(base+'/customers'+suffix);
   await page.getByRole('button',{name:locale==='ar'?'تحميل المزيد':'Load more',exact:true}).click();
   await page.getByRole('alert').waitFor();
   await page.getByRole('button',{name:locale==='ar'?'إعادة المحاولة':'Retry',exact:true}).click();
   await page.getByText(locale==='ar'?'عميل 52':'Customer 52',{exact:true}).filter({visible:true}).first().waitFor();
   assert.equal(await page.getByRole('button',{name:locale==='ar'?'تحميل المزيد':'Load more',exact:true}).count(),0);
   results.push({name:'53-customers-pagination-retry-complete',locale,width,passed:true});
   await page.getByRole('searchbox').fill('52');
   await page.waitForResponse(r=>r.url().includes('/api/customers?')&&new URL(r.url()).searchParams.get('q')==='52');
   await page.getByText(locale==='ar'?'عميل 52':'Customer 52',{exact:true}).filter({visible:true}).first().waitFor();
   assert.equal(await page.getByText(locale==='ar'?'عميل 0':'Customer 0',{exact:true}).count(),0);
   results.push({name:'global-directory-search',locale,width,passed:true});
   await page.getByRole('searchbox').fill('');await page.waitForResponse(r=>r.url().includes('/api/customers?')&&new URL(r.url()).searchParams.get('q')==='');
   await page.getByRole('combobox').selectOption('spent');
   await page.waitForResponse(r=>r.url().includes('sort=spent'));
   await page.getByText(locale==='ar'?'عميل 52':'Customer 52',{exact:true}).filter({visible:true}).first().waitFor();
   await page.getByText(locale==='ar'?'قيمة الحجوزات غير الملغاة':'Non-cancelled Booking Value',{exact:true}).first().waitFor();
   await page.getByText(locale==='ar'?'متوسط قيمة الحجوزات لكل عميل':'Average Booking Value per Customer',{exact:true}).waitFor();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await page.screenshot({path:`${out}/customers-${locale}-${width}.png`,fullPage:true});results.push({name:'global-sort-summary-responsive',locale,width,passed:true});
   await page.goto(base+'/new'+suffix);
   await page.locator('input[name=nameAr]').fill('Synthetic new customer');
   await page.locator('input[name=openingBalanceSar]').fill('12.34');
   const account=page.locator('select[name=openingOffsetAccountId]');await account.locator('option[value=equity]').waitFor({state:'attached'});assert.equal(await account.inputValue(),'');assert.equal(await account.locator('option[value=wrong]').count(),0);
   await page.locator('input[name=openingDate]').fill('2026-01-10');await page.locator('input[name=openingReference]').fill('Approved fixture');await account.selectOption('equity');await page.locator('input[name=openingApproved]').check();
   await page.locator('button[type=submit]').click();await page.waitForFunction(()=>window.fixtureNavigated);
   assert.equal(creates.length,1);assert.equal(creates[0].openingBalanceHalalas,1234);assert.equal(creates[0].opening.date,'2026-01-10');assert.equal(creates[0].opening.offsetAccountId,'equity');assert.ok(creates[0].idempotencyKey);
   results.push({name:'new-customer-explicit-opening-document',locale,width,passed:true});
   await page.goto(base+'/opening'+suffix);
   await page.locator('input[name=amount]').fill('12.34');await page.locator('input[name=openingDate]').fill('2026-01-10');await page.locator('input[name=openingReference]').fill('Approved fixture');await page.locator('select[name=openingOffsetAccountId]').selectOption('equity');await page.locator('input[name=openingApproved]').check();
   await page.locator('button[type=submit]').click();await page.waitForFunction(()=>window.fixtureChanged);
   assert.equal(postings.length,1);assert.equal(postings[0].expectedUpdatedAt,'2026-01-01T00:00:00.000Z');assert.equal(postings[0].amountHalalas,1234);
   results.push({name:'opening-panel-post-and-version',locale,width,passed:true});
   await page.goto(base+'/customer-detail'+suffix);
   const allBookings=page.getByText(locale==='ar'?'كل الحجوزات (بما فيها الملغاة)':'All Bookings (Including Cancelled)',{exact:true});await allBookings.waitFor();
   assert.ok((await allBookings.locator('..').innerText()).includes('16'));
   const netInvoices=page.getByText(locale==='ar'?'صافي الفواتير بعد الإشعارات':'Net Invoices after Credit Notes',{exact:true});assert.ok((await netInvoices.locator('..').innerText()).includes('2,415.50'));
   results.push({name:'distinct-all-booking-count-and-net-invoice-metrics',locale,width,passed:true});
   for(const kind of ['credited','refunded','cancelled','draft','open']){
    await page.goto(base+'/invoice-detail'+suffix+'&case='+kind);
    const expected=kind==='cancelled'?(locale==='ar'?'الفاتورة ملغاة؛ لا توجد خطة أقساط نشطة':'Invoice cancelled; no active payment plan'):kind==='draft'?(locale==='ar'?'الفاتورة مسودة؛ لا توجد خطة أقساط نشطة':'Draft invoice; no active payment plan'):kind==='open'?(locale==='ar'?'لا توجد خطة أقساط نشطة':'No active payment plan'):(locale==='ar'?'تمت تسوية الفاتورة؛ لا توجد خطة أقساط نشطة':'Invoice settled; no active payment plan');
    await page.getByText(expected,{exact:true}).waitFor();assert.equal(await page.getByText(locale==='ar'?'الحجز ملغى':'Booking is cancelled',{exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:locale==='ar'?'إنشاء خطة':'Create Plan',exact:true}).count(),kind==='open'?1:0);
    results.push({name:'standalone-invoice-plan-status-'+kind,locale,width,passed:true});
   }
   await page.goto(base+'/cancelled-booking'+suffix);await page.getByText(locale==='ar'?'الحجز ملغى':'Booking is cancelled',{exact:true}).waitFor();results.push({name:'cancelled-booking-message-preserved',locale,width,passed:true});
   for(const kind of ['paid','partial','credit','long','credit-before','credit-after']){
    await page.goto(base+'/print'+suffix+'&case='+kind);
    const settlement=page.getByTestId('invoice-settlement');await settlement.waitFor();
    if(kind!=='credit'){
     const label=locale==='ar'?'المتبقي المستحق للتحصيل':'Remaining collectible';const line=settlement.getByText(label,{exact:true}).locator('..');
     assert.ok((await line.innerText()).includes(['paid','credit-before','credit-after'].includes(kind)?'0.00':kind==='long'?'686.00':'7.50'));
    }else assert.ok(await settlement.getByText(locale==='ar'?'إشعار دائن — لا يمثل مطالبة تحصيل':'Credit note — not a collection demand',{exact:true}).count());
    if(kind!=='credit'){
     const refundable=settlement.getByText(locale==='ar'?'رصيد دائن قابل للاسترداد':'Refundable customer credit',{exact:true}).locator('..');assert.ok((await refundable.innerText()).includes(kind==='credit-before'?'4.00':'0.00'));
    }
    const pdf=`${out}/invoice-${kind}-${locale}-${width}.pdf`;await page.pdf({path:pdf,format:'A4',printBackground:true});assert.ok(fs.readFileSync(pdf).subarray(0,5).equals(Buffer.from('%PDF-')));
    const text=execFileSync('pdftotext',['-layout',pdf,'-'],{encoding:'utf8'});assert.ok(text.includes('INV-SYNTHETIC-'+kind));if(locale==='en'&&kind!=='credit')assert.match(text,new RegExp('Refundable customer credit\\s+'+(kind==='credit-before'?'4\\.00':'0\\.00')));if(kind==='long'){const info=execFileSync('pdfinfo',[pdf],{encoding:'utf8'});assert.ok(Number(info.match(/Pages:\s+(\d+)/)[1])>1);assert.ok(text.includes('Synthetic service 60'));}
    results.push({name:'actual-local-pdf-'+kind,locale,width,passed:true});
   }
   assert.deepEqual(errors,[]);
  }catch(e){await page.screenshot({path:`${out}/failure-${locale}-${width}.png`,fullPage:true}).catch(()=>{});throw e;}finally{await page.close();}
 }
 fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.length,pdfs:results.filter(r=>r.name.startsWith('actual-local-pdf')).length}));
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
