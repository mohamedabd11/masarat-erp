// Local component acceptance harness. Real subscription/permission components; synthetic GET responses only.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/workspace/uat41-work/ui');fs.mkdirSync(out,{recursive:true});
const port=Number(process.env.PORT||31370);
const messages={ar:JSON.parse(fs.readFileSync(source+'/messages/ar.json')),en:JSON.parse(fs.readFileSync(source+'/messages/en.json'))};
const stubs={
 'next-intl':`const messages=${JSON.stringify(messages)};export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';export const useTranslations=(ns='')=>(key,values={})=>{const value=(ns?ns+'.':'')+key;let result=value.split('.').reduce((v,k)=>v?.[k],messages[useLocale()])??key;for(const [k,v]of Object.entries(values))result=String(result).replace('{'+k+'}',String(v));return result;};`,
 '@masarat/firebase':`const role=new URLSearchParams(location.search).get('role')||'owner';const user={uid:'synthetic-'+role,agencyId:'fixture',email:role==='superadmin'?'root@fixture.invalid':role+'@fixture.invalid',displayName:'Synthetic '+role,claims:{role:role==='superadmin'?'owner':role}};export const useAuth=()=>({user,loading:false,signOut:()=>{},hasPermission:()=>role!=='viewer'});export const getApp=()=>({});`,
 'firebase/auth':`const auth={currentUser:{uid:'synthetic-owner',getIdToken:async()=> 'synthetic-local'}};export const getAuth=()=>auth;`,
 'next/navigation':`const params=new URLSearchParams(location.search);const router={push:()=>{},replace:()=>{},refresh:()=>{},back:()=>{}};export const useRouter=()=>router;export const useSearchParams=()=>params;export const usePathname=()=>'/'+(params.get('lang')||'en')+'/dashboard';`,
 'next/link':`import React from'react';export default function Link({children,prefetch,replace,scroll,...props}){return React.createElement('a',props,children)}`,
};
const entry=`import React from'react';import{createRoot}from'react-dom/client';import{SubscriptionProvider,useSubscription}from'@/providers/SubscriptionProvider';import Reports from'@/app/[locale]/(dashboard)/reports/page';function Content(){const s=useSubscription();return s.isLoading?<p>Loading account</p>:<div data-ready><Reports/></div>}createRoot(document.getElementById('root')).render(<SubscriptionProvider><Content/></SubscriptionProvider>);`;
async function main(){
 await build({stdin:{contents:entry,resolveDir:source,sourcefile:'uat41-ui.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',define:{'process.env':JSON.stringify({NODE_ENV:'development'})},logLevel:'silent',plugins:[{name:'stubs',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(out+'/fixture.css','utf8');
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'))}const u=new URL(r.url,'http://local'),lang=u.searchParams.get('lang');s.end(`<html data-theme="${u.searchParams.get('theme')}" lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-4"></main><script src="/fixture.js"></script></body></html>`)});
 await new Promise(r=>server.listen(port,'127.0.0.1',r));let browser;const results=[];
 try{browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 for(const lang of ['ar','en'])for(const theme of ['light','dark'])for(const width of (process.env.VAT_PRINT_ONLY?[1363]:process.env.VAT_TERMS?[360,1363]:[360,390,430,1280,1536,1920]))for(const kind of (process.env.VAT_PRINT_ONLY?['vat']:process.env.VAT_TERMS?['overview','profit']:width<640?['equity','pl','vat']:['equity','pl','cashflow','trial','vat'])){
  const page=await browser.newPage({viewport:{width,height:1000},colorScheme:theme==='light'?'dark':'light'}),errors=[],requests=[];page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https:\/\//,route=>route.abort());
  await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),p=url.pathname;requests.push({p,url:request.url(),method:request.method()});assert.equal(request.method(),'GET','No financial writes');let data;
   if(p==='/api/settings')data={agency:{plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01',nameAr:'وكالة اصطناعية',nameEn:'Synthetic Agency',isVatRegistered:true,vatRate:15},user:{role:'owner',permissions:null},overrides:[]};
   else if(p==='/api/reports/balance-sheet')data={asOf:'2026-12-29',accounts:[],assets:[{code:'1100',nameAr:'أصول',nameEn:'Assets',balance:949002}],liabilities:[{code:'2100',nameAr:'التزامات',nameEn:'Liabilities',balance:1968698}],equity:[{code:'3100',nameAr:'رأس المال',nameEn:'Capital',balance:1817399},{code:'3900',synthetic:true,balance:-2837095}],totalAssets:949002,totalLiabilities:1968698,totalEquity:-1019696,netProfit:-2837095,totalLiabilitiesAndEquity:949002,balanced:true};
   else if(p==='/api/reports/equity-movement')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},comparisonPeriod:{from:'2025-01-01',to:'2025-12-29'},currency:'SAR',current:{rows:[{code:'3100',nameAr:'رأس المال',nameEn:'Capital',opening:1000000,movement:817399,closing:1817399},{code:'unclosed-result',nameAr:'الربح / الخسارة غير المقفلة',nameEn:'Unclosed profit / loss',opening:0,movement:-2837095,closing:-2837095}],totals:{opening:1000000,movement:-2019696,closing:-1019696},difference:0,reconciled:true},comparison:{rows:[],totals:{opening:0,movement:1000000,closing:1000000},difference:0,reconciled:true}};
   else if(p==='/api/reports/cash-flow')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},operating:{netIncome:-2837095,adjustments:[],total:-1057331},investing:{lines:[],total:0},financing:{lines:[],total:1817399},netCashChange:760068,exchangeRateEffect:0,cashAndBankChange:760068,difference:0,isReconciled:true,unclassified:[]};
   else if(p==='/api/reports/dashboard')data={monthly:[{month:12,rev:438759,vat:61614,bookings:70,documents:50,revenue:1000,expenses:2838095,netIncome:-2837095}],typeMix:[],period:{from:'2026-01-01',to:'2026-12-29'}};
   else if(p.endsWith('/access'))data={uid:'synthetic-owner',agencyId:'fixture',role:'owner'};
   else if(p==='/api/accounting/coa')data={accounts:[]};
   else if(p==='/api/accounting/journal')data={entries:[],pagination:{total:0,totalPages:0}};
   else if(p==='/api/reports/pl')data={from:url.searchParams.get('from'),to:url.searchParams.get('to'),revenue:[{code:'4100',nameAr:'إيراد',nameEn:'Revenue',balance:141050}],expenses:[{code:'5000',nameAr:'مصروف',nameEn:'Expense',balance:287900}],totalRevenue:141050,totalExpenses:287900,netIncome:-146850};
   else if(p==='/api/accounting/trial-balance')data={asOf:url.searchParams.get('asOf'),from:url.searchParams.get('from'),rows:[],accounts:[],grandTotalDebit:951846,grandTotalCredit:951846,grandPeriodDebit:951846,grandPeriodCredit:951846,isBalanced:true};
   else if(p==='/api/reports/vat-return')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},sales:{count:1,netAmount:10000,vatAmount:1500,grossAmount:11500},creditNotes:{count:0,netAmount:0,vatAmount:0},purchases:{count:0,netAmount:0,vatAmount:0,linkedInputVat:0,inputVatDifference:0,unmatchedCount:0},summary:{standardRatedSales:10000,zeroRatedSales:0,exemptSales:0,outOfScopeSales:0,unclassifiedSales:0,unclassifiedCount:0,outputVat:1500,inputVat:0,netVatPayable:1500},reconciliation:{outputVatFromInvoices:1500,outputVatFromGl:1500,difference:0,reconciled:true}};
   else throw Error('Unexpected local request: '+p);
   await route.fulfill({json:data});
  });
  try{
   const ar=lang==='ar',names={overview:ar?'نظرة عامة':'Overview',profit:ar?'تحليل الربحية':'Profitability Analysis',equity:ar?'حركة حقوق الملكية':'Equity Movement',pl:ar?'قائمة الدخل':'Income Statement',cashflow:ar?'قائمة التدفقات النقدية':'Statement of Cash Flows',trial:ar?'ميزان المراجعة':'Trial Balance',vat:ar?'إقرار ضريبة القيمة المضافة':'VAT Return'};
   await page.goto(`http://127.0.0.1:${port}/?lang=${lang}&theme=${theme}`);await page.locator('[data-ready]').waitFor();
   const choose=async id=>{if(width<640)await page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true}).selectOption(id);else await page.getByRole('tab',{name:names[id],exact:true}).click();};
   await choose(kind);const panel=page.getByRole('tabpanel',{name:names[kind],exact:true});
   if(process.env.VAT_TERMS){
    const label=ar?'صافي ضريبة المخرجات':'Net Output VAT';await panel.getByText(label,{exact:true}).waitFor();await panel.getByText(ar?'بعد الإشعارات وقبل خصم ضريبة المدخلات':'After notes, before input VAT',{exact:true}).waitFor();
    const figures=await panel.locator('p.tabular-nums').evaluateAll(ns=>ns.map(n=>({text:n.textContent,overflow:n.scrollWidth>n.clientWidth+1})));assert.ok(figures.length>=4);assert.ok(figures.every(n=>!n.overflow));assert.ok(figures.some(n=>n.text.includes('616.14')));
    const dl=page.waitForEvent('download');await page.getByRole('button',{name:ar?'تصدير':'Export',exact:true}).click();await page.getByRole('button',{name:ar?'تصدير CSV':'Export CSV',exact:true}).click();const download=await dl;const csvFile=out+`/${kind}-${lang}-${theme}-${width}.csv`;await download.saveAs(csvFile);const csv=fs.readFileSync(csvFile,'utf8');assert.ok(csv.includes(label));assert.ok(csv.includes(ar?'قبل خصم المدخلات':'before input VAT'));assert.ok(csv.includes('616.14'));
    if(width===1363&&theme==='light'){await page.emulateMedia({media:'print'});await page.pdf({path:out+`/${kind}-${lang}-${theme}.pdf`,format:'A4',printBackground:true});await page.emulateMedia({media:'screen'});}
    await page.screenshot({path:out+`/${kind}-${lang}-${theme}-${width}.png`,fullPage:true});assert.deepEqual(errors,[]);results.push({kind,lang,theme,width,PASS:true,writeCount:0,csvFileName:download.suggestedFilename(),outputVatBeforeInputVat:true,fullAmounts:true});continue;
   }
   const result=panel.locator(kind==='pl'?'p.tabular-nums':['cashflow','vat'].includes(kind)?'.tabular-nums':'table').first();await result.waitFor();
   assert.equal(await page.locator('[role=tablist]').textContent().then(t=>t.includes('ZATCA')),false);
   const title=panel.getByRole('heading',{name:names[kind],exact:true});await title.waitFor();assert.equal(await page.title(),names[kind]);
   if(width<640){const selector=page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true});const box=await selector.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);assert.equal(await selector.locator('option').count(),12);}
   else {const boxes=await page.getByRole('tab').evaluateAll(ns=>ns.map(n=>{const r=n.getBoundingClientRect();return {l:r.left,r:r.right};}));assert.equal(boxes.length,12);assert.ok(boxes.every(b=>b.l>=0&&b.r<=width),'all 12 reports visible without horizontal scrolling');const first=page.getByRole('tab').first();await first.focus();await page.keyboard.press('End');assert.equal(await page.getByRole('tab',{selected:true}).textContent(),names.vat);await choose(kind);await result.waitFor();}
   const fields=panel.locator('input[type=date]'),from=fields.nth(kind==='trial'?1:0),to=fields.nth(kind==='trial'?0:1);
   await to.fill('2026-12-29');await from.fill('2026-12-30');
   await panel.getByRole('alert').filter({hasText:ar?'تاريخ البداية قبل تاريخ النهاية أو مساويًا له':'start date must be on or before the end date'}).waitFor();
   assert.equal(await result.count(),0);const before=requests.length;
   const outputs=page.getByRole('button').filter({hasText:ar?/^(طباعة|تصدير)/:/^(Print|Export)/});for(const b of await outputs.all())assert.ok(await b.isDisabled());
   const refresh=panel.getByRole('button',{name:kind==='pl'?(ar?'تطبيق الفترة':'Apply dates'):(ar?'تحديث':'Refresh'),exact:true});if(kind!=='vat')assert.ok(await refresh.isDisabled());
   await page.waitForTimeout(20);assert.equal(requests.length,before);
   await from.fill('2026-12-29');if(['equity','cashflow','pl'].includes(kind))await refresh.click();await result.waitFor();await title.waitFor();
   assert.equal(await panel.getByRole('alert').count(),0);
   assert.equal(await from.inputValue(),'2026-12-29');assert.equal(await to.inputValue(),'2026-12-29');
   await to.fill('2027-01-01');await from.fill('2026-12-31');if(['equity','cashflow','pl'].includes(kind)){assert.equal(await result.count(),0);await refresh.click();}await result.waitFor();
   const downloadPromise=page.waitForEvent('download');
   if(kind==='vat'){await page.getByRole('button',{name:ar?'تصدير':'Export',exact:true}).click();await page.getByRole('button',{name:ar?'تصدير CSV':'Export CSV',exact:true}).click();}
   else await page.getByRole('button',{name:ar?'تصدير CSV':'Export CSV',exact:true}).click();
   const download=await downloadPromise,file=out+`/${kind}-${lang}-${theme}-${width}.csv`;await download.saveAs(file);const csv=fs.readFileSync(file,'utf8');assert.ok(csv.includes(names[kind]));assert.ok(download.suggestedFilename().endsWith('.csv'));assert.ok(download.suggestedFilename().includes('2026-12-31'));assert.ok(download.suggestedFilename().includes('2027-01-01'));
   if(kind==='vat'){assert.ok(csv.includes(ar?'مسودة مراجعة':'review draft'));assert.ok(csv.includes('2026-12-31'));}
   if(kind==='equity')assert.ok(csv.includes('2025-01-01')); // comparative fixture retained
   await page.evaluate(()=>{const getter=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'contentWindow').get;Object.defineProperty(HTMLIFrameElement.prototype,'contentWindow',{get(){const win=getter.call(this);if(win)win.print=()=>{window.didPrint=true;window.printHTML=win.document.documentElement.outerHTML;win.dispatchEvent(new Event('afterprint'));};return win;}});});
   await page.getByRole('button',{name:ar?'طباعة':'Print',exact:true}).last().click();await page.waitForFunction(()=>window.didPrint===true);
   assert.equal(await page.locator('input[type=date]').first().getAttribute('lang'),lang);
   const html=await page.evaluate(()=>window.printHTML);assert.ok(html.includes('data-print-content'));assert.ok(!/<(input|button|select|textarea)\b/.test(html),'no controls in isolated paper');
   if(width===1536&&theme==='light'){
    const paper=await browser.newPage();await paper.route(/^https:\/\//,r=>r.abort());await paper.setContent(html);for(const format of ['A4','Letter'])await paper.pdf({path:out+`/${kind}-${lang}-${format}.pdf`,format,printBackground:true,displayHeaderFooter:false});await paper.close();
   }
   assert.deepEqual(errors,[]);assert.ok(requests.every(r=>r.method==='GET'));
   const fieldsInBounds=await fields.evaluateAll(ns=>ns.every(n=>{const r=n.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth}));assert.ok(fieldsInBounds,'date fields within viewport');
   await page.screenshot({path:out+`/${kind}-${lang}-${theme}-${width}.png`,fullPage:true});console.log(JSON.stringify({kind,lang,theme,width,PASS:true}));results.push({kind,lang,theme,width,PASS:true,csvFileName:download.suggestedFilename(),requestCount:requests.length,writeCount:0,invalidNoRequest:true,correctedSameDay:true,yearBoundary:true,staleOutputBlocked:true});
  }catch(e){await page.screenshot({path:out+`/FAIL-${kind}-${lang}-${theme}-${width}.png`,fullPage:true});throw e}finally{await page.close()}
 }
 }finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({cases:results.length,passed:results.filter(x=>x.PASS).length}))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
