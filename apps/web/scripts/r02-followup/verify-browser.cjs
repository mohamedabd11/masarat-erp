// Local actual components; synthetic identity, GETs and presentation-metadata PATCH only.
const fs=require('node:fs'),http=require('node:http'),path=require('node:path'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium,expect}=req('@playwright/test'),out=path.resolve(process.argv[2]);
const stubs={
 '@masarat/firebase':`const q=new URLSearchParams(location.search),agencyId=q.get('agency'),role=q.get('role');export const useAuth=()=>({user:{uid:agencyId+'-'+role,agencyId,claims:{role}},loading:false});export const getApp=()=>({});`,
 'firebase/auth':`const auth={currentUser:{uid:new URLSearchParams(location.search).get('agency')+'-'+new URLSearchParams(location.search).get('role'),getIdToken:async()=> 'synthetic'}};export const getAuth=()=>auth;`,
 'next-intl':`export const useLocale=()=>new URLSearchParams(location.search).get('lang');`,
 'next/link':`import React from'react';export default function Link({children,prefetch,...props}){return <a {...props}>{children}</a>}`,
};
const entry=`import React from'react';import{createRoot}from'react-dom/client';import{SubscriptionProvider}from'@/providers/SubscriptionProvider';import Draft from'@/app/[locale]/(dashboard)/reports/financial-statements/page';createRoot(document.getElementById('root')).render(<SubscriptionProvider><Draft/></SubscriptionProvider>);`;
const emptyReview=()=>({classes:{},equityEntries:{},framework:{edition:'unconfirmed',eligible:'unconfirmed',earlyAdoption:false,endorsementReference:''},oci:'unassessed',ociReference:'',notes:Object.fromEntries(Array.from({length:8},(_,i)=>[String(i+1),{status:'draft',ar:'',en:'',reference:''}]))});
const initial=()=>{const review=emptyReview();if(process.env.LONG_NOTES==='1'){review.notes['1'].ar=Array.from({length:200},(_,i)=>'بيان NOTE-'+i).join(' ');review.notes['1'].en=Array.from({length:200},(_,i)=>'text NOTE-'+i).join(' ');review.notes['1'].reference='Synthetic long disclosure'}return {revision:0,updatedBy:null,updatedAt:null,review}};
function statement(period,opening,long){const movement=2000,closing=opening+movement,asset={code:'1100',nameAr:'نقد اصطناعي',nameEn:'Synthetic cash',balance:closing},capital={code:'3100',nameAr:'رأس مال اصطناعي',nameEn:'Synthetic capital',balance:opening},liabilities=long?Array.from({length:60},(_,i)=>({code:String(2100+i),nameAr:'التزام اصطناعي ROW-L'+i,nameEn:'Synthetic liability ROW-L'+i,balance:150})):[];
 const row=(code,name,op,result)=>({code,nameAr:name,nameEn:name,opening:op,periodResult:result,closingTransfer:0,pendingClassification:0,closing:op+result});
 return {period,position:{assetGroups:[{key:'current_asset',total:closing,entries:[asset]},...(long?[{key:'non_current_asset',total:9000,entries:[{code:'1600',nameAr:'أصل ثابت اصطناعي',nameEn:'Synthetic fixed asset',balance:9000}]}]:[])],liabilityGroups:long?[{key:'current_liability',total:9000,entries:liabilities}]:[],equityRows:[capital,{code:'unclosed-result',synthetic:true,nameAr:'نتيجة اصطناعية',nameEn:'Synthetic result',balance:movement}],totalAssets:closing+(long?9000:0),totalLiabilities:long?9000:0,totalEquity:closing,totalLiabilitiesAndEquity:closing+(long?9000:0),difference:0,balanced:true,classificationPending:false},income:{revenueGroups:[{key:'operating_revenue',total:movement,entries:[{code:'4100',nameAr:'إيراد اصطناعي',nameEn:'Synthetic revenue',balance:movement}]}],expenseGroups:[{key:'cost_of_sales',total:0,entries:[]}],grossProfit:movement,operationalReferenceGrossProfit:movement,classificationPending:false,netIncome:movement,totalRevenue:movement,totalExpenses:0},cash:{opening,closing,operating:{netIncome:movement,adjustments:[],total:movement},investing:{lines:[],total:0},financing:{lines:[],total:0},unclassified:[],mixedFinancingCount:0,netCashChange:movement,exchangeRateEffect:0,ledgerDifference:0,isReconciled:true},equity:{rows:[row('3100','Capital',opening,0),row('unclosed-result','Result',0,movement)],totals:{opening,periodResult:movement,closingTransfer:0,pendingClassification:0,closing},difference:0,resultDifference:0,classificationPending:false},otherComprehensiveIncome:null,reviewIssues:['eligibility','disclosures']};
}
(async()=>{
 fs.mkdirSync(out,{recursive:true});await build({stdin:{contents:entry,resolveDir:source,loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',define:{'process.env':'{"NODE_ENV":"development"}'},logLevel:'silent',plugins:[{name:'stubs',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(out+'/fixture.css','utf8'),server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'))}const q=new URL(r.url,'http://local').searchParams,l=q.get('lang');if(process.env.UAT_PRINT_CSP)s.setHeader('content-security-policy',process.env.UAT_PRINT_CSP);s.end(`<html lang="${l}" dir="${l==='ar'?'rtl':'ltr'}" data-theme="${q.get('theme')}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><main class="p-4" id="root"></main><script src="/fixture.js"></script></body></html>`)});
 await new Promise(r=>server.listen(31403,'127.0.0.1',r));const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']}),results=[];
 try{for(const profile of (process.env.ROLES?.split(',')??['default']))for(const lang of ['ar','en'])for(const theme of (process.env.THEMES?.split(',')??['light','dark']))for(const width of (process.env.WIDTHS?.split(',').map(Number)??[360,1536])){
  const agency=lang==='ar'?'A':'B',role=profile==='default'?(lang==='ar'?'owner':'accountant'):profile,page=await browser.newPage({viewport:{width,height:950}}),errors=[],calls=[],saved=new Map();let currentLang=lang;const exerciseConflict=width===1536&&lang==='en'&&theme==='dark';let conflict=exerciseConflict;
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);await page.route(/^https:\/\//,r=>r.abort());
  await page.route('**/api/**',async route=>{const request=route.request(),url=new URL(request.url()),user={uid:agency+'-'+role,agencyId:agency,role};calls.push({path:url.pathname,method:request.method()});
   if(url.pathname==='/api/settings')return route.fulfill({json:{agency:{nameAr:'وكالة '+agency,nameEn:'Agency '+agency,plan:'active',subscriptionStatus:'active'},user,overrides:[]}});
   if(url.pathname==='/api/reports/access')return route.fulfill({json:user});
   if(url.pathname==='/api/reports/financial-statements/review'){
    if(request.method()==='PATCH'){const body=request.postDataJSON();assert.equal(body.reason,'Synthetic browser review');assert.equal(body.period.from,'2026-12-31');assert.equal(body.period.to,'2026-12-31');assert.equal(body.review.classes['1100'],'current_asset');const key=body.period.from+'/'+body.period.to,prior=saved.get(key)||initial();if(conflict){conflict=false;saved.set(key,{...prior,revision:1});return route.fulfill({status:409,json:{error:'conflict'}})}if(body.expectedRevision!==prior.revision)return route.fulfill({status:409,json:{error:'conflict'}});const next={revision:prior.revision+1,updatedBy:user.uid,updatedAt:'2026-12-31T12:00:00Z',review:body.review};saved.set(key,next);return route.fulfill({json:next})}
    return route.fulfill({json:{history:[{userId:user.uid,createdAt:'2026-12-31',metadata:{reason:'Synthetic browser review'}}]}});
   }
   assert.equal(request.method(),'GET');assert.equal(url.pathname,'/api/reports/financial-statements');if(['viewer','booking_agent','agent','staff'].includes(role))return route.fulfill({status:403,json:{error:'Access denied'}});const q=url.searchParams,period={from:q.get('from'),to:q.get('to')},comparisonPeriod={from:q.get('compareFrom'),to:q.get('compareTo')};
   const current=statement(period,agency==='A'?12000:27000,width===1536);
   if(process.env.CASH_GAP==='1')Object.assign(current.cash,{netCashChange:2800,ledgerDifference:-800,unclassifiedNet:-800,
     unexplainedDifference:0,isReconciled:false,unclassified:[{code:'1990',nameAr:'تسوية اصطناعية',nameEn:'Synthetic adjustment',amount:-800}]});
   return route.fulfill({json:{status:'draft',currency:'SAR',period,comparisonPeriod,current,comparison:agency==='A'?statement(comparisonPeriod,10000,width===1536):null,firstPostedDate:'2025-12-19',accountingReview:'required',oci:'unassessed',reviews:{current:saved.get(period.from+'/'+period.to)||initial(),comparison:initial()},reviewCatalogue:[{code:'1100',nameAr:'النقد',nameEn:'Cash',type:'asset',subType:null,suggested:'current_asset'}],equityReviewEntries:{current:[],comparison:[]}}});
  });
  await page.addInitScript(()=>{const original=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'contentWindow').get;Object.defineProperty(HTMLIFrameElement.prototype,'contentWindow',{get(){const win=original.call(this);if(win&&this.dataset.printDocument)win.print=()=>{window.printHTML=this.contentDocument.documentElement.outerHTML};return win}})});
  try{const origin='http://127.0.0.1:31403/';await page.goto(origin+`?lang=${lang}&agency=${agency}&role=${role}&theme=${theme}`);
   if(['viewer','booking_agent','agent','staff'].includes(role)){await page.getByRole('alert').first().waitFor();assert.equal(await page.locator('table').count(),0);assert.equal(await page.locator('details[data-financial-review]').count(),0);assert.equal(calls.filter(c=>c.method!=='GET').length,0);assert.deepEqual(errors,[]);results.push({lang,theme,width,agency,role,denied:true,financialWrites:0,syntheticMetadataWrites:0,PASS:true});continue}
   const output=()=>page.getByRole('button',{name:currentLang==='ar'?'تصدير CSV':'Export CSV',exact:true}),print=()=>page.getByRole('button',{name:currentLang==='ar'?'طباعة المسودة':'Print draft',exact:true});await output().waitFor();await page.waitForFunction(()=>![...document.querySelectorAll('button')].find(b=>['Export CSV','تصدير CSV'].includes(b.textContent)).disabled);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   const pending=page.waitForEvent('download');await output().click();const file=await pending;const csvPath=out+`/draft-${lang}-${theme}-${width}.csv`;await file.saveAs(csvPath);const csv=fs.readFileSync(csvPath,'utf8');assert.ok(csv.includes(agency==='A'?'وكالة A':'Agency B'));assert.ok(!csv.includes(agency==='A'?'Agency B':'وكالة A'));assert.ok(csv.includes(agency==='A'?'"140","120"':'"290",""'));
   if(process.env.CASH_GAP==='1'){
    const rows=csv.split('\n');
    assert.ok(rows.some(row=>row.includes(lang==='ar'?'صافي التسويات غير المصنفة':'Net unclassified adjustments')&&row.includes('"-8"')));
    assert.ok(rows.some(row=>row.includes(lang==='ar'?'فرق المطابقة بعد التسويات غير المصنفة':'Remaining difference after unclassified adjustments')&&row.includes('"0"')));
   }
   if(width===1536&&theme==='light'&&process.env.SKIP_PDF!=='1'){
    await print().click();await page.waitForFunction(()=>!!window.printHTML);const html=await page.evaluate(()=>window.printHTML);assert.ok(html.includes('data-r02-page-break'));assert.ok(!html.includes('data-financial-review'));fs.writeFileSync(out+`/draft-${lang}.html`,html);
    const paper=await browser.newPage();await paper.setContent(html);for(const format of ['A4','Letter'])await paper.pdf({path:out+`/draft-${lang}-${format}.pdf`,format,printBackground:true});await paper.close();
   }
   const labels=()=>currentLang==='ar'?['بداية الفترة','نهاية الفترة','بداية المقارنة','نهاية المقارنة']:['Period start','Period end','Comparative start','Comparative end'];
   const dates=['2026-12-31','2026-12-31','2026-12-30','2026-12-30'];for(const [i,label]of labels().entries())await page.getByLabel(label,{exact:true}).fill(dates[i]);assert.ok(await output().isDisabled());await page.getByRole('button',{name:currentLang==='ar'?'عرض المسودة':'View draft',exact:true}).click();await page.waitForFunction(()=>![...document.querySelectorAll('button')].find(b=>['Export CSV','تصدير CSV'].includes(b.textContent)).disabled);
   const next=new URL(page.url());currentLang=lang==='ar'?'en':'ar';next.searchParams.set('lang',currentLang);await page.goto(next.href);await output().waitFor();for(const [i,label]of labels().entries())assert.equal(await page.getByLabel(label,{exact:true}).inputValue(),dates[i]);await page.reload();for(const [i,label]of labels().entries())assert.equal(await page.getByLabel(label,{exact:true}).inputValue(),dates[i]);
   await page.getByLabel(labels()[0],{exact:true}).fill('2027-01-01');const dirty=new URL(page.url());dirty.searchParams.set('lang',lang);currentLang=lang;await page.goto(dirty.href);assert.equal(await page.getByLabel(labels()[0],{exact:true}).inputValue(),'2027-01-01');assert.ok(await output().isDisabled());await page.getByLabel(labels()[0],{exact:true}).fill(dates[0]);await page.waitForFunction(()=>![...document.querySelectorAll('button')].find(b=>['Export CSV','تصدير CSV'].includes(b.textContent)).disabled);
   const panel=page.locator('details[data-financial-review="2026-12-31/2026-12-31"]');
   await panel.locator('summary').first().click();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Review editor has no mobile overflow');
   const selector=panel.getByLabel(lang==='ar'?'تصنيف 1100':'Class 1100',{exact:true});
   const save=panel.getByRole('button',{name:lang==='ar'?'حفظ مراجعة العرض':'Save presentation review',exact:true});
   assert.ok(await save.isDisabled());
   assert.equal(await panel.getByRole('checkbox',{name:lang==='ar'?'توثيق نسخة تاريخية من هذه الفترة':'Record an evidenced historical snapshot',exact:true}).count(),['owner','admin'].includes(role)?1:0);
   await panel.getByRole('button',{name:lang==='ar'?'املأ المقترحات للمراجعة دون حفظ':'Fill suggestions for review without saving',exact:true}).click();
   assert.equal(await selector.inputValue(),'current_asset');
   await expect(output()).toBeDisabled();await expect(print()).toBeDisabled();
   assert.equal(calls.filter(call=>call.method==='PATCH').length,0);
   await panel.getByRole('button',{name:lang==='ar'?'إلغاء التعديلات':'Discard edits',exact:true}).click();
   assert.equal(await selector.inputValue(),'');
   await expect(output()).toBeEnabled();await expect(print()).toBeEnabled();
   await selector.selectOption('current_asset');
   await panel.getByLabel(lang==='ar'?'سبب حفظ المراجعة':'Reason for saving review').fill('Synthetic browser review');
   await save.click();
   if(exerciseConflict){
    await panel.getByRole('alert').waitFor();await expect(output()).toBeDisabled();await expect(print()).toBeDisabled();
    await page.reload();await panel.locator('summary').first().click();await selector.selectOption('current_asset');
    await panel.getByLabel('Reason for saving review').fill('Synthetic browser review');await save.click();
   }
   await page.waitForFunction(expected=>[...document.querySelectorAll('details[data-financial-review]')].some(x=>new RegExp('revision: '+expected+'|المراجعة: '+expected).test(x.textContent)),exerciseConflict?2:1);
   await expect(output()).toBeEnabled();await expect(print()).toBeEnabled();
   assert.ok(calls.every(c=>c.method==='GET'||(c.method==='PATCH'&&c.path==='/api/reports/financial-statements/review')));assert.deepEqual(errors,[]);await page.screenshot({path:out+`/review-${lang}-${theme}-${width}.png`,fullPage:true});results.push({lang,theme,width,agency,role,localeReloadDirtyPeriodPreserved:true,scopedMetadataSaved:true,revisionConflictExercised:exerciseConflict,financialWrites:0,syntheticMetadataWrites:1,PASS:true});
  }finally{await page.close()}
 }}finally{await browser.close();await new Promise(r=>server.close(r));fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({cases:results.length,passed:results.length}))}
})().catch(e=>{console.error(e);process.exitCode=1});
