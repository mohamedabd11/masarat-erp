// RESUME=1 is for an interrupted run of the same runtime source only; default runs every case.
// Local component acceptance harness. Real subscription/permission components; synthetic GET responses only.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/workspace/uat45-work/ui');fs.mkdirSync(out,{recursive:true});
const actor=process.env.ROLE||'owner',zoom=Number(process.env.FONT_SCALE||1);
const layoutOnly=true,landscapeOnly=false;
const port=Number(process.env.PORT||31371),finalOnly=process.env.FINAL_OUTPUT_ONLY==='1',resultsName=finalOnly?'output-results.json':'all-results.json';
const messages={ar:JSON.parse(fs.readFileSync(source+'/messages/ar.json')),en:JSON.parse(fs.readFileSync(source+'/messages/en.json'))};
const stubs={
 'next-intl':`const messages=${JSON.stringify(messages)};export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';export const useTranslations=(ns='')=>(key,values={})=>{const value=(ns?ns+'.':'')+key;let result=value.split('.').reduce((v,k)=>v?.[k],messages[useLocale()])??key;for(const [k,v]of Object.entries(values))result=String(result).replace('{'+k+'}',String(v));return result;};`,
 '@masarat/firebase':`const role=new URLSearchParams(location.search).get('role')||'owner';const user={uid:'synthetic-'+role,agencyId:'fixture',email:role==='superadmin'?'root@fixture.invalid':role+'@fixture.invalid',displayName:'Synthetic '+role,claims:{role:role==='superadmin'?'owner':role}};export const useAuth=()=>({user,loading:false,signOut:()=>{},hasPermission:()=>role!=='viewer'});export const getApp=()=>({});`,
 'firebase/auth':`const auth={currentUser:{uid:'synthetic-${actor}',getIdToken:async()=> 'synthetic-local'}};export const getAuth=()=>auth;`,
 'next/navigation':`const params=new URLSearchParams(location.search);const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{}};export const useRouter=()=>router;export const useSearchParams=()=>params;export const usePathname=()=>'/'+(params.get('lang')||'en')+'/dashboard';`,
 'next/link':`import React from'react';export default function Link({children,prefetch,replace,scroll,...props}){return React.createElement('a',props,children)}`,
};
const entry=`import React from'react';import{createRoot}from'react-dom/client';import{SubscriptionProvider,useSubscription}from'@/providers/SubscriptionProvider';import Reports from'@/app/[locale]/(dashboard)/reports/page';function Content(){const s=useSubscription();return s.isLoading?<p>Loading account</p>:<div data-ready><Reports/></div>}createRoot(document.getElementById('root')).render(<SubscriptionProvider><Content/></SubscriptionProvider>);`;
async function main(){
 await build({stdin:{contents:entry,resolveDir:source,sourcefile:'uat41-ui.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',define:{'process.env':JSON.stringify({NODE_ENV:'development'})},logLevel:'silent',plugins:[{name:'stubs',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(out+'/fixture.css','utf8');
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'))}if(process.env.UAT_PRINT_CSP)s.setHeader('content-security-policy',process.env.UAT_PRINT_CSP);const u=new URL(r.url,'http://local'),lang=u.searchParams.get('lang');s.end(`<html data-theme="${u.searchParams.get('theme')}" lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-4"></main><script src="/fixture.js"></script></body></html>`)});
 await new Promise(r=>server.listen(port,'127.0.0.1',r));let browser;const results=process.env.RESUME==='1'&&fs.existsSync(out+'/'+resultsName)?JSON.parse(fs.readFileSync(out+'/'+resultsName)):[];
 try{browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 for(const lang of ['ar','en'])for(const theme of (layoutOnly?['light','dark']:['light']))for(const width of (zoom===2?[1280,1536]:[360,390,430,1280,1536,1920]))for(const length of (layoutOnly?['short']:['short','long']))for(const kind of (layoutOnly?['overview']:finalOnly?['trial','ar','cashflow']:['overview','trial','pl','bs','cashflow','equity','ar','ap','profit','booking-profit','supplier-profit','vat'])){
  if(landscapeOnly&&kind!=='trial')continue;
  if(process.env.REPORTS&&!process.env.REPORTS.split(',').includes(kind))continue;
  if(finalOnly&&length==='long'&&kind!=='cashflow')continue;
  if(results.some(r=>r.actor===actor&&r.lang===lang&&r.theme===theme&&r.width===width&&r.fontScale===zoom&&r.PASS))continue;
  const page=await browser.newPage({viewport:{width,height:1000},colorScheme:theme==='light'?'dark':'light'}),errors=[],requests=[];page.setDefaultTimeout(Number(process.env.UAT_UI_TIMEOUT_MS || 30000));page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https:\/\//,route=>route.abort());
  await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),p=url.pathname;requests.push({p,url:request.url(),method:request.method()});assert.equal(request.method(),'GET','No financial writes');let data;
   if(p==='/api/settings')data={agency:{plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01',nameAr:(length==='long'?'وكالة عربية طويلة لاختبار التفاف الترويسة '.repeat(2)+'AGENCY-A':'وكالة اصطناعية AGENCY-A'),nameEn:'Synthetic Agency AGENCY-A',isVatRegistered:true,vatRate:15},user:{role:actor,permissions:null},overrides:[]};
   else if(p==='/api/reports/balance-sheet')data={asOf:'2026-12-29',accounts:[],assets:[{code:'1100',nameAr:'أصول',nameEn:'Assets',balance:949002}],liabilities:[{code:'2100',nameAr:'التزامات',nameEn:'Liabilities',balance:1968698}],equity:[{code:'3100',nameAr:'رأس المال',nameEn:'Capital',balance:1817399},{code:'3900',synthetic:true,balance:-2837095}],totalAssets:949002,totalLiabilities:1968698,totalEquity:-1019696,netProfit:-2837095,totalLiabilitiesAndEquity:949002,balanced:true};
   else if(p==='/api/reports/equity-movement')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},comparisonPeriod:{from:'2025-01-01',to:'2025-12-29'},currency:'SAR',current:{rows:[{code:'3100',nameAr:'رأس المال',nameEn:'Capital',opening:1000000,movement:817399,closing:1817399},{code:'unclosed-result',nameAr:'الربح / الخسارة غير المقفلة',nameEn:'Unclosed profit / loss',opening:0,movement:-2837095,closing:-2837095}],totals:{opening:1000000,movement:-2019696,closing:-1019696},difference:0,reconciled:true},comparison:{rows:[],totals:{opening:0,movement:1000000,closing:1000000},difference:0,reconciled:true}};
   else if(p==='/api/reports/cash-flow')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},operating:{netIncome:-2837095,adjustments:Array.from({length:15},(_,i)=>({labelAr:'تسوية تشغيلية '+(i+1),labelEn:'Operating adjustment '+(i+1),amount:i===14?379764:100000})),total:-1057331},investing:{lines:[],total:0},financing:{lines:[],total:1817399},netCashChange:760068,exchangeRateEffect:0,cashAndBankChange:760068,difference:0,isReconciled:true,unclassified:[]};
   else if(p==='/api/reports/dashboard')data={monthly:[{month:12,rev:438759,vat:61614,bookings:70,documents:50,revenue:1000,expenses:2838095,netIncome:-2837095}],typeMix:[],period:{from:'2026-01-01',to:'2026-12-29'}};
   else if(p.endsWith('/access'))data={uid:'synthetic-'+actor,agencyId:'fixture',role:actor};
   else if(p==='/api/accounting/coa')data={accounts:[]};
   else if(p==='/api/accounting/journal')data={entries:[],pagination:{total:0,totalPages:0}};
   else if(p==='/api/reports/pl')data={from:url.searchParams.get('from'),to:url.searchParams.get('to'),revenue:[{code:'4100',nameAr:'إيراد',nameEn:'Revenue',balance:141050}],expenses:[{code:'5000',nameAr:'مصروف',nameEn:'Expense',balance:287900}],totalRevenue:141050,totalExpenses:287900,netIncome:-146850};
   else if(p==='/api/accounting/trial-balance')data={asOf:url.searchParams.get('asOf'),from:url.searchParams.get('from'),rows:[],accounts:[],grandTotalDebit:951846,grandTotalCredit:951846,grandPeriodDebit:951846,grandPeriodCredit:951846,isBalanced:true};
   else if(p==='/api/reports/vat-return')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},sales:{count:1,netAmount:10000,vatAmount:1500,grossAmount:11500},creditNotes:{count:0,netAmount:0,vatAmount:0},purchases:{count:0,netAmount:0,vatAmount:0,linkedInputVat:0,inputVatDifference:0,unmatchedCount:0},summary:{standardRatedSales:10000,zeroRatedSales:0,exemptSales:0,outOfScopeSales:0,unclassifiedSales:0,unclassifiedCount:0,outputVat:1500,inputVat:0,netVatPayable:1500},reconciliation:{outputVatFromInvoices:1500,outputVatFromGl:1500,difference:0,reconciled:true}};
   else if(p==='/api/reports/aging')data={asOf:url.searchParams.get('asOf'),detailSnapshotDate:url.searchParams.get('asOf'),historicalDetailAvailable:true,summary:{current:1234,days1to30:0,days31to60:0,days61to90:0,days91plus:0,totalOutstanding:1234},customers:[{customerId:'fixture',customerNameAr:'عميل اصطناعي',customerNameEn:'Synthetic customer',invoiceCount:1,current:1234,days1to30:0,days31to60:0,days61to90:0,days91plus:0,totalOutstanding:1234}],reconciliation:{agingTotalOutstanding:1234,glReceivableBalance:1234,openingBalanceHalalas:0,subledgerTotal:1234,difference:0,reconciled:true},deposits:null};
   else if(p==='/api/reports/supplier-aging')data={
    rows:[{supplierId:'fixture',supplierName:'Synthetic supplier / مورد اصطناعي',supplierType:'hotel',current:8000,days31_60:0,days61_90:0,days91plus:0,unallocated:0,total:8000}],
    totals:{current:8000,days31_60:0,days61_90:0,days91plus:0,unallocated:0,total:8000},
    reconciliation:{supplierBalanceTotal:-15033,grossPayablesHalalas:8000,recoverableHalalas:23033,unlinkedVoucherNetHalalas:-10333,
      unassignedInvoiceCostHalalas:88818,unassignedCostDocuments:[{invoiceId:'internal-fixture-id',number:'INV-AP-FIXTURE',amountHalalas:88818}],
      apGlBalance:63452,difference:78485,unexplainedDifference:0,balanceSnapshotDate:'2026-12-30',historicalSnapshotAvailable:true}
   };
   else if(p==='/api/reports/booking-profitability')data={rows:[{groupKey:'hotel',label:'Synthetic booking / حجز اصطناعي',bookingCount:1,totalRevenue:2000,totalCost:1000,totalProfit:1000,marginPct:50}],totals:{totalRevenue:2000,totalCost:1000,totalProfit:1000,marginPct:50},priceBasis:{operationalGrossHalalas:2300,operationalVatHalalas:300,cancelledGrossHalalas:0,cancelledVatHalalas:0},from:'2026-01-01',to:'2026-12-30'};
   else if(p==='/api/reports/supplier-profitability')data={from:'2026-01-01',to:'2026-12-31',rows:[{supplierId:'fixture',supplierName:'Synthetic supplier / مورد اصطناعي',paymentCount:1,bookingCount:1,totalRevenue:2000,totalCost:1000,totalProfit:1000,marginPct:50}],totals:{totalRevenue:2000,totalCost:1000,totalProfit:1000,marginPct:50}};
   else throw Error('Unexpected local request: '+p);
   if(p==='/api/accounting/trial-balance'){data.rows=[{code:'1100',nameAr:'نقدية اصطناعية',nameEn:'Synthetic cash',type:'asset',level:3,openDebit:0,openCredit:0,periodDebit:1234,periodCredit:0,totalDebit:1234,totalCredit:0,balance:1234,isDebitNormal:true}];data.accounts=[];}
   if(length==='long'){
    const extend=(rows)=>Array.from({length:60},(_,i)=>({...rows[0],id:'row-'+i,code:String(1100+i),customerId:'row-'+i,supplierId:'row-'+i,groupKey:'row-'+i,nameAr:'اسم اصطناعي طويل / ROW-'+i,nameEn:'Synthetic long description / ROW-'+i,customerNameAr:'عميل / ROW-'+i,customerNameEn:'Customer / ROW-'+i,supplierName:'Supplier / ROW-'+i,label:'Booking / ROW-'+i}));
    if(data.rows?.length)data.rows=extend(data.rows);if(data.customers?.length)data.customers=extend(data.customers);if(data.revenue?.length)data.revenue=extend(data.revenue);if(data.assets?.length)data.assets=extend(data.assets);if(data.current?.rows?.length)data.current.rows=extend(data.current.rows);
    if(data.operating)data.operating.adjustments=Array.from({length:60},(_,i)=>({labelAr:'تسوية / ROW-'+i,labelEn:'Adjustment / ROW-'+i,amount:100}));
   }

   if(process.env.UAT44==='1'&&p==='/api/reports/supplier-aging')for(const row of data.rows)row.supplierName=(length==='long'?row.supplierName+' / ':'')+'اسم مورد طويل / LONG-SUPPLIER-NAME '.repeat(8);
   await route.fulfill({json:data});
  });
  try{
   const ar=lang==='ar';await page.addInitScript(()=>{const getter=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'contentWindow').get;Object.defineProperty(HTMLIFrameElement.prototype,'contentWindow',{get(){const win=getter.call(this);if(win)win.print=()=>{window.printHTML=win.document.documentElement.outerHTML;window.printText=win.document.body.textContent;win.dispatchEvent(new Event('afterprint'));};return win;}});});
   await page.goto(`http://127.0.0.1:${port}/?lang=${lang}&theme=${theme}&report=${kind}&role=${actor}`);await page.locator('[data-ready]').waitFor();
   const panel=page.getByRole('tabpanel');await page.waitForFunction(()=>{const b=[...document.querySelectorAll('button')].find(x=>['Print','طباعة'].includes(x.textContent.trim()));return b&&!b.disabled;});
   assert.equal(await page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true}).inputValue(),kind);
   const picker=page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true}),find=page.getByLabel(ar?'البحث عن تقرير':'Find a report',{exact:true});
   if(zoom===2)await page.evaluate(()=>document.documentElement.style.fontSize='200%');
   assert.equal(await picker.evaluate(node=>getComputedStyle(node).fontSize),zoom===2?'32px':'16px');
   assert.equal(await picker.locator('option').count(),actor==='owner'?12:10);
   assert.deepEqual(await picker.locator('optgroup').evaluateAll(nodes=>nodes.map(n=>n.label)),ar?['القوائم المالية','التقارير المساندة','الإقرارات الضريبية']:['Financial statements','Supporting reports','Tax returns']);
   assert.ok(!(await picker.locator('optgroup').evaluateAll(nodes=>nodes.map(n=>n.label))).some(n=>/Draft|مسودة/.test(n)));
   assert.equal(await picker.locator('option[value=equity]').locator('..').getAttribute('label'),ar?'التقارير المساندة':'Supporting reports');
   const before=requests.length;await find.fill('NO-MATCH-SYNTHETIC');await page.getByRole('status').filter({hasText:ar?'لا توجد تقارير':'No matching reports'}).waitFor();await find.fill('');assert.equal(requests.length,before,'Local picker search makes no API requests');
   await picker.focus();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await page.keyboard.press('Escape');await page.keyboard.press('ArrowUp');await page.keyboard.press('Enter');await page.keyboard.press('Escape');
   await page.waitForFunction(()=>document.querySelector('select[aria-controls=report-panel]').value==='overview');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No page overflow');
   const ratio=await picker.evaluate(node=>{const rgb=v=>v.match(/[\d.]+/g).slice(0,3).map(Number).map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4}),lum=v=>{const c=rgb(v);return c[0]*.2126+c[1]*.7152+c[2]*.0722},s=getComputedStyle(node),a=lum(s.color),b=lum(s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)});assert.ok(ratio>=4.5,'Picker text contrast '+ratio);
   await page.screenshot({path:out+`/picker-${actor}-${lang}-${theme}-${width}-zoom${zoom}.png`,fullPage:true});
   if(actor==='owner'&&width===360&&zoom===1){
    await picker.selectOption('supplier-profit');await page.getByText(ar?'نسبة الفرق لا تحتسب لأن قيمة الحجوزات صفر.':'Percentage is not calculable when booking value is zero.',{exact:false}).count();
    await page.locator('[data-report-table-region]').waitFor();await page.locator('[data-report-scroll-help]').waitFor();
    await page.setViewportSize({width:1536,height:1000});await page.waitForFunction(()=>!document.querySelector('[data-report-scroll-help]'));assert.equal(await page.locator('[data-report-table-region]').getAttribute('tabindex'),null);
   }
   assert.deepEqual(errors,[]);results.push({actor,lang,theme,width,fontScale:zoom,PASS:true,writeCount:0,localSearchRequests:0,contrast:ratio});fs.writeFileSync(out+'/'+resultsName,JSON.stringify(results,null,2));console.log(JSON.stringify(results.at(-1)));continue;
  }catch(e){await page.screenshot({path:out+`/FAIL-${kind}-${lang}-${theme}-${width}.png`,fullPage:true});throw e}finally{await page.close()}
 }
 }finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/'+resultsName,JSON.stringify(results,null,2));console.log(JSON.stringify({cases:results.length,passed:results.filter(x=>x.PASS).length}))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
