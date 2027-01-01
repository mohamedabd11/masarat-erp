// RESUME=1 is for an interrupted run of the same runtime source only; default runs every case.
// Local component acceptance harness. Real subscription/permission components; synthetic GET responses only.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/workspace/uat47-work/ui');fs.mkdirSync(out,{recursive:true});
const layoutOnly=process.env.LAYOUT_ONLY==='1',landscapeOnly=process.env.LANDSCAPE_ONLY==='1';
const port=Number(process.env.PORT||31371),finalOnly=process.env.FINAL_OUTPUT_ONLY==='1',resultsName=finalOnly?'output-results.json':'all-results.json';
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
 const server=http.createServer((r,s)=>{if(r.url.startsWith('/fonts/')){const name=path.basename(r.url);if(!/^(Tajawal|Amiri)-(Regular|Bold)\.ttf$/.test(name)){s.statusCode=404;return s.end()}s.setHeader('content-type','font/ttf');return s.end(fs.readFileSync(source+'/public/fonts/'+name));}if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'))}if(process.env.UAT_PRINT_CSP)s.setHeader('content-security-policy',process.env.UAT_PRINT_CSP);const u=new URL(r.url,'http://local'),lang=u.searchParams.get('lang');s.end(`<html data-theme="${u.searchParams.get('theme')}" lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-4"></main><script src="/fixture.js"></script></body></html>`)});
 await new Promise(r=>server.listen(port,'127.0.0.1',r));let browser;const results=process.env.RESUME==='1'&&fs.existsSync(out+'/'+resultsName)?JSON.parse(fs.readFileSync(out+'/'+resultsName)):[];
 try{browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 for(const lang of (process.env.LANGS?process.env.LANGS.split(','):['ar','en']))for(const theme of (layoutOnly?['light','dark']:['light']))for(const width of (process.env.WIDTHS?process.env.WIDTHS.split(',').map(Number):layoutOnly?[360,390,430,1280,1536,1920]:[1536]))for(const length of (layoutOnly?(process.env.LONG_LAYOUT==='1'?['long']:['short']):['short','long']))for(const kind of (layoutOnly?['trial','ap','bs']:finalOnly?['trial','ar','cashflow']:['overview','trial','pl','bs','cashflow','equity','ar','ap','profit','booking-profit','supplier-profit','vat'])){
  if(process.env.LENGTHS&&!process.env.LENGTHS.split(',').includes(length))continue;
  if(landscapeOnly&&kind!=='trial')continue;
  if(process.env.REPORTS&&!process.env.REPORTS.split(',').includes(kind))continue;
  if(finalOnly&&length==='long'&&kind!=='cashflow')continue;
  if(results.some(r=>r.kind===kind&&r.lang===lang&&(layoutOnly||r.length===length)&&(!layoutOnly||r.theme===theme&&r.width===width)&&r.PASS))continue;
  const page=await browser.newPage({viewport:{width,height:1000},colorScheme:theme==='light'?'dark':'light'}),errors=[],requests=[];page.setDefaultTimeout(Number(process.env.UAT_UI_TIMEOUT_MS || 30000));page.on('pageerror',e=>errors.push(e.message));
  await page.route(/^https:\/\//,route=>route.abort());
  await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),p=url.pathname;requests.push({p,url:request.url(),method:request.method()});assert.equal(request.method(),'GET','No financial writes');let data;
   if(p==='/api/settings')data={agency:{plan:'active',subscriptionStatus:'active',subscriptionEndDate:'2099-01-01',nameAr:(length==='long'?(process.env.LONG_EN_NAME?'An exceptionally long registered agency name for testing document heading wrapping '.repeat(3):'وكالة عربية طويلة لاختبار التفاف الترويسة '.repeat(2))+'AGENCY-A':'وكالة اصطناعية AGENCY-A'),nameEn:'Synthetic Agency AGENCY-A',isVatRegistered:true,vatRate:15},user:{role:'owner',permissions:null},overrides:[]};
   else if(p==='/api/reports/balance-sheet')data={asOf:'2026-12-29',accounts:[],assets:[{code:'1100',nameAr:'أصول',nameEn:'Assets',balance:949002}],liabilities:[{code:'2100',nameAr:'التزامات',nameEn:'Liabilities',balance:1968698}],equity:[{code:'3100',nameAr:'رأس المال',nameEn:'Capital',balance:1817399},{code:'3900',synthetic:true,balance:-2837095}],totalAssets:949002,totalLiabilities:1968698,totalEquity:-1019696,netProfit:-2837095,totalLiabilitiesAndEquity:949002,balanced:true};
   else if(p==='/api/reports/equity-movement')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},comparisonPeriod:{from:'2025-01-01',to:'2025-12-29'},currency:'SAR',current:{rows:[{code:'3100',nameAr:'رأس المال',nameEn:'Capital',opening:1000000,movement:817399,closing:1817399},{code:'unclosed-result',nameAr:'الربح / الخسارة غير المقفلة',nameEn:'Unclosed profit / loss',opening:0,movement:-2837095,closing:-2837095}],totals:{opening:1000000,movement:-2019696,closing:-1019696},difference:0,reconciled:true},comparison:{rows:[],totals:{opening:0,movement:1000000,closing:1000000},difference:0,reconciled:true}};
   else if(p==='/api/reports/cash-flow')data={period:{from:url.searchParams.get('from'),to:url.searchParams.get('to')},operating:{netIncome:-2837095,adjustments:Array.from({length:15},(_,i)=>({labelAr:'تسوية تشغيلية '+(i+1),labelEn:'Operating adjustment '+(i+1),amount:i===14?379764:100000})),total:-1057331},investing:{lines:[],total:0},financing:{lines:[],total:1817399},netCashChange:760068,exchangeRateEffect:0,cashAndBankChange:760068,difference:0,isReconciled:true,unclassified:[]};
   else if(p==='/api/reports/dashboard')data={monthly:[{month:12,rev:438759,vat:61614,bookings:70,documents:50,revenue:1000,expenses:2838095,netIncome:-2837095}],typeMix:[],period:{from:'2026-01-01',to:'2026-12-29'}};
   else if(p.endsWith('/access'))data={uid:'synthetic-owner',agencyId:'fixture',role:'owner'};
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
   if(p==='/api/reports/balance-sheet'&&length==='long'){
    const line=(code,ar,en,balance)=>({id:code,code,nameAr:ar,nameEn:en,balance});
    const assets=[line('1100','أصل اصطناعي ROW-A0','Synthetic asset ROW-A0',1000000)];
    const liabilities=Array.from({length:60},(_,i)=>line(String(2000+i),'التزام اصطناعي طويل ROW-L'+i,'Long synthetic liability ROW-L'+i,15000));
    const equity=[line('3100','رأس مال ROW-E0','Capital ROW-E0',100000)];
    data={asOf:url.searchParams.get('asOf'),assets,liabilities,equity,totalAssets:1000000,totalLiabilities:900000,totalEquity:100000,netProfit:0,totalLiabilitiesAndEquity:1000000,balanced:true,accounts:[...assets.map(x=>({...x,type:'asset'})),...liabilities.map(x=>({...x,type:'liability'})),...equity.map(x=>({...x,type:'equity'}))].map(x=>({...x,parentId:null,level:3,allowDirectEntry:true,isActive:true}))};
   }
   if(p==='/api/accounting/trial-balance'){data.rows=[{code:'1100',nameAr:'نقدية اصطناعية',nameEn:'Synthetic cash',type:'asset',level:3,openDebit:0,openCredit:0,periodDebit:1234,periodCredit:0,totalDebit:1234,totalCredit:0,balance:1234,isDebitNormal:true}];data.accounts=[];}
   if(length==='long'){
    const extend=(rows)=>Array.from({length:60},(_,i)=>({...rows[0],id:'row-'+i,code:String(1100+i),customerId:'row-'+i,supplierId:'row-'+i,groupKey:'row-'+i,nameAr:'اسم اصطناعي طويل / ROW-'+i,nameEn:'Synthetic long description / ROW-'+i,customerNameAr:'عميل / ROW-'+i,customerNameEn:'Customer / ROW-'+i,supplierName:'Supplier / ROW-'+i,label:'Booking / ROW-'+i}));
    if(data.rows?.length)data.rows=extend(data.rows);if(data.customers?.length)data.customers=extend(data.customers);if(data.revenue?.length)data.revenue=extend(data.revenue);if(data.assets?.length&&p!=='/api/reports/balance-sheet')data.assets=extend(data.assets);if(data.current?.rows?.length)data.current.rows=extend(data.current.rows);
    if(data.operating)data.operating.adjustments=Array.from({length:60},(_,i)=>({labelAr:'تسوية / ROW-'+i,labelEn:'Adjustment / ROW-'+i,amount:100}));
   }

   if(p==='/api/accounting/trial-balance'){
    const count=length==='long'?30:1,opening=length==='long'?4600000000:20000;
    const cash=Array.from({length:count},(_,i)=>({code:String(1100+i),nameAr:length==='long'?'نقدية / ROW-'+i:'نقدية اصطناعية',nameEn:length==='long'?'Cash / ROW-'+i:'Synthetic cash',type:'asset',level:3,openDebit:opening,openCredit:0,periodDebit:1234,periodCredit:300,totalDebit:opening+1234,totalCredit:300,balance:opening+934,isDebitNormal:true}));
    const capital=Array.from({length:count},(_,i)=>({code:String(3100+i),nameAr:length==='long'?'حقوق ملكية / ROW-'+(i+count):'رأس مال اصطناعي',nameEn:length==='long'?'Equity / ROW-'+(i+count):'Synthetic capital',type:'equity',level:3,openDebit:0,openCredit:opening,periodDebit:300,periodCredit:1234,totalDebit:300,totalCredit:opening+1234,balance:opening+934,isDebitNormal:false}));
    data.rows=[...cash,...capital];data.grandPeriodDebit=data.grandPeriodCredit=count*1534;data.grandTotalDebit=data.grandTotalCredit=count*(opening+1534);data.isBalanced=true;
    if(process.env.TRIAL_DEPTH&&length==='long'){
     const nested=[3,4,5].map((level,i)=>({id:`nested-${level}`,parentId:i?`nested-${level-1}`:null,code:`119${i}`,nameAr:`مستوى ${level}`,nameEn:`Depth ${level}`,type:'asset',level,isActive:true,allowDirectEntry:level===5}));
     Object.assign(cash.at(-1),nested.at(-1));
     data.accounts=nested;
    }
   }
   if(process.env.UAT44==='1'&&p==='/api/reports/supplier-aging')for(const row of data.rows)row.supplierName=(length==='long'?row.supplierName+' / ':'')+'اسم مورد طويل / LONG-SUPPLIER-NAME '.repeat(8);
   await route.fulfill({json:data});
  });
  try{
   const ar=lang==='ar';await page.addInitScript(()=>{const getter=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'contentWindow').get;Object.defineProperty(HTMLIFrameElement.prototype,'contentWindow',{get(){const win=getter.call(this);if(win)win.print=()=>{window.printHTML=win.document.documentElement.outerHTML;window.printText=win.document.body.textContent;win.dispatchEvent(new Event('afterprint'));};return win;}});});
   const query=new URLSearchParams({lang,theme,report:kind});
   if(kind==='trial'&&process.env.TRIAL_DEPTH)query.set('trialDepth',process.env.TRIAL_DEPTH);
   if(kind==='trial'&&process.env.TRIAL_FROM){query.set('trialFrom',process.env.TRIAL_FROM);query.set('trialTo','2026-12-31');}
   await page.goto(`http://127.0.0.1:${port}/?${query}`);await page.locator('[data-ready]').waitFor();
   const panel=page.getByRole('tabpanel');await page.waitForFunction(()=>{const b=[...document.querySelectorAll('button')].find(x=>['Print','طباعة','Landscape print','طباعة أفقية'].includes(x.textContent.trim()));return b&&!b.disabled;});
   assert.equal(await page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true}).inputValue(),kind);
   if(layoutOnly&&process.env.UAT44==='1'){
    if(kind==='ap'){
      const controls=page.locator('[data-ap-controls]');const overflow=await controls.evaluate(node=>{const box=node.getBoundingClientRect();return [...node.querySelectorAll('input,button')].some(child=>{const r=child.getBoundingClientRect();return r.left<box.left-1||r.right>box.right+1;});});assert.equal(overflow,false,'Controls stay inside their card');
      if(width<640){const totals=page.locator('[data-ap-mobile-totals]');assert.ok(await totals.isVisible());assert.ok((await totals.innerText()).includes('80.00'));const detail=page.getByText(ar?'تفاصيل أعمار الذمم':'Aging details',{exact:true}).first();await detail.click();assert.ok((await detail.locator('..').innerText()).includes(ar?'غير موزع':'Unallocated'));}
    }
    if(theme==='dark'){
      const border=await page.evaluate(()=>{const row=document.querySelector('tbody tr.border-slate-50')||document.querySelector('tbody tr');if(!row)return null;return{color:getComputedStyle(row).borderBottomColor,token:getComputedStyle(document.documentElement).getPropertyValue('--surface-border').trim()};});if(kind==='trial')assert.ok(border&&border.color!=='rgb(248, 250, 252)','Dark row dividers use surface border');
    }
   }
   if(kind==='bs'){const sections=await panel.locator('[data-balance-sheet-sections]').evaluate(node=>[...node.querySelectorAll('h3')].map(h=>({top:h.getBoundingClientRect().top,width:h.parentElement.parentElement.getBoundingClientRect().width})));assert.equal(sections.length,3);assert.ok(sections[1].top>sections[0].top&&sections[2].top>sections[1].top,'Assets, liabilities and equity remain vertical');assert.ok(Math.max(...sections.map(s=>s.width))-Math.min(...sections.map(s=>s.width))<1,'Equal balance section widths');assert.ok(await panel.locator('[data-balance-sheet-final-total]').isVisible());}
   if(kind==='trial'){
    const geometry=await panel.locator('[data-trial-balance-table]').evaluate(table=>{
      const headers=[...table.querySelectorAll('thead [data-trial-column]')],rows=[...table.querySelectorAll('tbody tr')].filter(row=>row.querySelectorAll('[data-trial-column]').length===8),footer=table.querySelector('tfoot tr');
      return headers.map((head,i)=>{const h=head.getBoundingClientRect();const cells=[...rows.map(row=>row.querySelectorAll('[data-trial-column]')[i]),footer.querySelectorAll('[data-trial-column]')[i]];return{key:head.dataset.trialColumn,width:h.width,left:h.left,cells:cells.map(cell=>{const c=cell.getBoundingClientRect(),n=cell.querySelector('[data-trial-number]'),s=getComputedStyle(n);return{left:c.left,width:c.width,align:s.textAlign,direction:s.direction,overflow:n.scrollWidth>n.clientWidth+1}})}});
    });
    assert.equal(geometry.length,8);for(const col of geometry)for(const cell of col.cells){assert.ok(Math.abs(cell.left-col.left)<1&&Math.abs(cell.width-col.width)<1,'Header/body/footer column geometry');assert.equal(cell.align,'right');assert.equal(cell.direction,'ltr');assert.equal(cell.overflow,false,'Numeric glyphs do not overflow');}
    assert.ok(Math.max(...geometry.map(c=>c.width))-Math.min(...geometry.map(c=>c.width))<1,'Equal financial column widths');
    if(width<640){const summary=panel.locator('[data-trial-mobile-summary]');assert.ok(await summary.isVisible());assert.ok((await summary.innerText()).includes(ar?'الأرصدة الختامية':'Closing balances'));const region=panel.locator('[data-report-table-region]');const reached=await region.evaluate(node=>{node.scrollLeft=getComputedStyle(node).direction==='rtl'?-node.scrollWidth:node.scrollWidth;const last=node.querySelector('thead tr:last-child th:last-child').getBoundingClientRect(),bounds=node.getBoundingClientRect();return last.left>=bounds.left-1&&last.right<=bounds.right+1});assert.ok(reached,'Last financial column is reachable in either writing direction');}
   }
   if(layoutOnly){
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'No page-level horizontal overflow');
    const picker=page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true});assert.equal(await picker.locator('option').count(),12);
    const find=page.getByLabel(ar?'البحث عن تقرير':'Find a report',{exact:true});await find.fill('NONMATCHING-SYNTHETIC');await page.getByRole('status').filter({hasText:ar?'لا توجد تقارير تطابق البحث':'No matching reports'}).waitFor();assert.equal(await picker.inputValue(),kind);await find.fill('');
    if(kind==='ap'){const details=panel.locator('details[data-print-appendix]');await details.locator('summary').focus();await page.keyboard.press('Enter');assert.ok(await details.evaluate(node=>node.open));for(const value of ['888.18','634.52','INV-AP-FIXTURE'])assert.ok((await details.innerText()).includes(value));}
    await page.screenshot({path:out+`/layout-${kind}-${lang}-${theme}-${width}.png`,fullPage:true});assert.deepEqual(errors,[]);results.push({kind,lang,theme,width,PASS:true,writeCount:0});fs.writeFileSync(out+'/'+resultsName,JSON.stringify(results,null,2));console.log(JSON.stringify(results.at(-1)));continue;
   }
   const dl=page.waitForEvent('download').then(value=>({value}),error=>({error}));if(['overview','profit','vat'].includes(kind)){await page.getByRole('button',{name:ar?'تصدير':'Export',exact:true}).click();await page.getByRole('button',{name:ar?'تصدير CSV':'Export CSV',exact:true}).click();}else await page.getByRole('button',{name:ar?'تصدير CSV':'Export CSV',exact:true}).click();
   const outcome=await dl;if(outcome.error)throw outcome.error;const download=outcome.value;assert.ok(download.suggestedFilename().endsWith('.csv'));await download.saveAs(out+`/all-${kind}-${lang}-${length}.csv`);
   if(['ar','bs','trial'].includes(kind)){
    const csv=fs.readFileSync(out+`/all-${kind}-${lang}-${length}.csv`,'utf8');
    const labels=kind==='ar'?(ar?['نطاق تفاصيل العملاء','مطابقة دفتر الأستاذ لكامل الوكالة']:['Customer detail scope','Agency-wide ledger reconciliation'])
      :kind==='bs'?(ar?['كما في تاريخ','إجمالي الالتزامات وحقوق الملكية']:['As of date','Total liabilities and equity'])
      :(ar?['كما في تاريخ','الإجمالي الكلي']:['As of date','Grand Total']);
    for(const label of labels) assert.ok(csv.includes('"'+label+'"'));
   }
   if(kind==='ap'){
    const csv=fs.readFileSync(out+`/all-${kind}-${lang}-${length}.csv`,'utf8');
    assert.ok(csv.includes(ar?'"طرح الأرصدة المستردة من الموردين","-230.33"':'"Less supplier recoverables","-230.33"'));
    for(const amount of ['-150.33','-103.33','888.18','634.52']) assert.ok(csv.includes('"'+amount+'"'));
    assert.ok(csv.includes('"INV-AP-FIXTURE","888.18"'));
    assert.ok(csv.includes(ar?'"الفرق غير المفسر","0"':'"Unexplained difference","0"'));
    assert.ok(!csv.includes('internal-fixture-id'));
   }
   if(kind==='trial')for(const format of ['A4','Letter']){
    await page.getByLabel(ar?'حجم ورق PDF':'PDF paper size',{exact:true}).selectOption(format.toLowerCase());
    const downloaded=page.waitForEvent('download',{timeout:45000});
    await page.getByRole('button',{name:ar?'حفظ PDF':'Save PDF',exact:true}).click();
    const download=await downloaded;await download.saveAs(out+`/direct-trial-${lang}-${length}-${format}.pdf`);
   }
   await page.getByRole('button',{name:(ar?'طباعة':'Print'),exact:true}).last().click();await page.waitForFunction(()=>!!window.printHTML);
   const printedHeader=page.locator('[data-financial-report-header]');assert.equal(await printedHeader.count(),1);assert.equal(await printedHeader.locator('h2').count(),1);assert.equal(await printedHeader.evaluate(node=>getComputedStyle(node).textAlign),'center');assert.equal(await page.getByLabel(ar?'اختر التقرير':'Choose a report',{exact:true}).evaluate(node=>getComputedStyle(node).fontSize),'16px');
   const html=await page.evaluate(()=>window.printHTML),text=await page.evaluate(()=>window.printText);
   const agency=ar?'AGENCY-A':'Synthetic Agency AGENCY-A';
   assert.ok((await printedHeader.getAttribute('data-report-agency')).includes(agency));
   assert.ok(text.includes(agency),'authorized agency name in the selected language');assert.ok(!text.includes('العملة: ريال سعودي (SAR)'));assert.ok(html.includes('text-align: center'));assert.ok(text.includes(ar?'العملة: ريال سعودي':'Currency: Saudi riyal'));assert.ok(text.includes(ar?'كما في تاريخ':'As of') || !['trial','bs','ar','ap'].includes(kind));assert.ok(!/<(input|button|select|textarea)\b/.test(html));assert.ok(!text.includes('Choose a report'));assert.ok(!text.includes('Export CSV'));
   if(landscapeOnly)assert.ok(html.includes('size: landscape;'));
   if(kind==='cashflow'){
    assert.ok(html.includes('data-print-compact-report'));
    assert.ok(!html.includes('data-print-redundant'));
    assert.equal((html.match(/<header data-print-heading=/g)||[]).length,1);
   }
   assert.ok(!html.includes('data-print-appendix'),'Default document excludes optional diagnostic details');
   if(kind==='bs'){
    assert.ok((html.match(/data-balance-print-section=/g)||[]).length>=3);
    assert.equal((html.match(/data-balance-print-total=/g)||[]).length,1);
    assert.ok(!html.includes('data-balance-sheet-kpis'),'No duplicate KPI cards in print');
   }
   if(kind==='trial'){
    assert.deepEqual(await panel.locator('th[scope=colgroup]').allTextContents(),ar?['رصيد أول المدة','حركة الفترة','المجاميع','الأرصدة الختامية']:['Opening balances','Period movements','Totals','Closing balances']);
    const csv=fs.readFileSync(out+`/all-${kind}-${lang}-${length}.csv`,'utf8');const first=csv.split(/\r?\n/).find(line=>line.startsWith('"1100",'));assert.ok(first);const fields=[...first.matchAll(/"((?:[^"]|"")*)"/g)].map(m=>m[1]);assert.equal(fields.length,12);const o=length==='long'?4600000000:20000;assert.deepEqual(fields.slice(4).map(v=>Math.round(Number(v)*100)),[o,0,1234,300,o+1234,300,o+934,0]);
    assert.ok(csv.split(/\r?\n/).some(line=>line.startsWith(ar?'"الوكالة",':'"Agency",')&&line.includes(agency)));
    if(process.env.TRIAL_FROM)assert.ok(csv.includes(`"${process.env.TRIAL_FROM}"`));
    if(process.env.TRIAL_DEPTH&&length==='long'){
     assert.ok(csv.includes('\n"1190",'));
     assert.equal(csv.includes('\n"1191",'),process.env.TRIAL_DEPTH!=='3');
     assert.equal(csv.includes('\n"1192",'),process.env.TRIAL_DEPTH==='all');
    }
    assert.ok(!text.includes(ar?'المدين يساوي الدائن':'Debit = Credit'));assert.equal(text.split(ar?'ميزان المراجعة':'Trial Balance').length-1,1);}
   if(['ap','ar','cashflow'].includes(kind)){
    await page.evaluate(()=>{window.printHTML='';});await page.getByRole('button',{name:ar?'طباعة ملحق المطابقة':'Print reconciliation appendix',exact:true}).click();await page.waitForFunction(()=>!!window.printHTML);
    const appendix=await page.evaluate(()=>window.printHTML);assert.ok(appendix.includes('data-print-appendix'));
    if(kind==='ap')for(const value of ['150.33','103.33','888.18','634.52','INV-AP-FIXTURE'])assert.ok(appendix.includes(value),value);
    fs.writeFileSync(out+`/appendix-${kind}-${lang}-${length}.html`,appendix);const appendixPage=await browser.newPage();await appendixPage.setContent(appendix);for(const format of ['A4','Letter'])await appendixPage.pdf({path:out+`/appendix-${kind}-${lang}-${length}-${format}.pdf`,format,printBackground:true});await appendixPage.close();
   }
   fs.writeFileSync(out+`/all-${kind}-${lang}-${length}.html`,html);const paper=await browser.newPage();await paper.route(/^https:\/\//,r=>r.abort());await paper.setContent(html);for(const format of ['A4','Letter']){
    if(kind==='trial'){await paper.emulateMedia({media:'print'});await paper.evaluate(mm=>document.body.style.width=mm+'mm',format==='A4'?273:255.4);const bad=await paper.locator('[data-trial-balance-table] td.tabular-nums').evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>({text:n.textContent,width:n.clientWidth,scroll:n.scrollWidth})));assert.deepEqual(bad,[],'Amounts fit their print cells');await paper.evaluate(()=>document.body.style.width='');}
    await paper.pdf({path:out+`/all-${kind}-${lang}-${length}-${format}.pdf`,format,landscape:false,preferCSSPageSize:landscapeOnly||kind==='trial',printBackground:true});
   }await paper.close();
   if(length==='short')await page.screenshot({path:out+`/all-${kind}-${lang}.png`,fullPage:true});
   // Locale/theme/reload reuse the same validated report query, without persisting report data.
   const old=new URL(page.url());old.searchParams.set('lang',ar?'en':'ar');old.searchParams.set('theme','dark');await page.goto(old.href);await page.waitForFunction(()=>{const b=[...document.querySelectorAll('button')].find(x=>['Print','طباعة','Landscape print','طباعة أفقية'].includes(x.textContent.trim()));return b&&!b.disabled;});assert.equal(await page.getByLabel(ar?'Choose a report':'اختر التقرير',{exact:true}).inputValue(),kind);
   if(kind==='trial'){const ratio=await page.evaluate(()=>{const row=[...document.querySelectorAll('tbody tr')].find(n=>n.className.includes('bg-blue-50'));if(!row)return 0;const cell=row.querySelector('td:last-child'),rgb=v=>v.match(/[\d.]+/g).slice(0,3).map(Number).map(n=>{n/=255;return n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4;}),lum=v=>{const c=rgb(v);return c[0]*0.2126+c[1]*0.7152+c[2]*0.0722;},a=lum(getComputedStyle(row).backgroundColor),b=lum(getComputedStyle(cell).color);return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);});assert.ok(ratio>=4.5,'populated category contrast '+ratio);await page.screenshot({path:out+`/populated-trial-dark-${lang}-${length}.png`,fullPage:true});}
   assert.deepEqual(errors,[]);results.push({kind,lang,length,printFormats:['A4','Letter'],csv:true,localeThemeReload:true,PASS:true,writeCount:0});fs.writeFileSync(out+'/'+resultsName,JSON.stringify(results,null,2));console.log(JSON.stringify(results.at(-1)));
  }catch(e){await page.screenshot({path:out+`/FAIL-${kind}-${lang}-${theme}-${width}.png`,fullPage:true});throw e}finally{await page.close()}
 }
 }finally{await browser?.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/'+resultsName,JSON.stringify(results,null,2));console.log(JSON.stringify({cases:results.length,passed:results.filter(x=>x.PASS).length}))}
}
main().catch(e=>{console.error(e);process.exitCode=1});
