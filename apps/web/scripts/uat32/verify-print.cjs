// Actual print page and component, synthetic data only. No live accounts or mutations.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict'),{createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json')),{build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test');
const out=path.resolve(process.argv[2]||'/tmp/masarat-uat32-print');fs.mkdirSync(out,{recursive:true});
const stubs={
 'next-intl':`export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';`,
 '@masarat/firebase':`const user={uid:'fixture',agencyId:'fixture',claims:{role:'owner'}};export const useAuth=()=>({user,loading:false});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'local-fixture'}});`,
};
const scenarios={
 paid:{total:12000,vat:0,paid:12000,credited:0,due:0,refundable:0,type:'380',status:'paid'},
 partial:{total:1150,vat:150,paid:400,credited:0,due:750,refundable:0,type:'388',status:'partial'},
 credit:{total:1150,vat:150,paid:0,credited:0,due:0,refundable:0,type:'381',status:'issued'},
 long:{total:69000,vat:9000,paid:400,credited:0,due:68600,refundable:0,type:'388',status:'partial',lines:60},
 'credit-before':{total:1000,vat:0,paid:400,credited:1000,due:0,refundable:400,type:'380',status:'credit_noted'},
 'credit-after':{total:1000,vat:0,paid:0,credited:1000,due:0,refundable:0,type:'380',status:'credit_noted'},
 large:{total:123456789,vat:0,paid:0,credited:0,due:123456789,refundable:0,type:'380',status:'issued'},
 'large-tax':{total:115000000,vat:15000000,paid:0,credited:0,due:115000000,refundable:0,type:'388',status:'issued'},
};
const money=n=>(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
async function main(){
 await build({stdin:{contents:`import React from'react';import{createRoot}from'react-dom/client';import Print from'@/app/[locale]/(dashboard)/invoices/[id]/print/page';createRoot(document.getElementById('root')).render(<Print params={{locale:new URLSearchParams(location.search).get('lang')||'en',id:'fixture'}}/>);`,resolveDir:source,sourcefile:'uat32-print.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',logLevel:'silent',plugins:[{name:'synthetic',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(process.env.UAT32_CSS||'/tmp/uat32.css','utf8');
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'));}const lang=new URL(r.url,'http://local').searchParams.get('lang')||'en';s.setHeader('content-type','text/html');s.end(`<html lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><aside>SYNTHETIC-DASHBOARD-OUTSIDE</aside><main id="root" class="p-3"></main><script src="/fixture.js"></script></body></html>`);});
 await new Promise(resolve=>server.listen(31364,'127.0.0.1',resolve));let browser;const results=[];
 try{browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 for(const locale of ['ar','en'])for(const width of [360,390,1280]){
  const page=await browser.newPage({viewport:{width,height:900}});page.setDefaultTimeout(8000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
   const p=new URL(route.request().url()).pathname,kind=new URL(page.url()).searchParams.get('case'),f=scenarios[kind];let data={};
   assert.equal(route.request().method(),'GET');
   if(p==='/api/settings')data={agency:{nameAr:'وكالة اصطناعية',nameEn:'Synthetic agency',isVatRegistered:f.vat>0}};
   if(p==='/api/invoices/fixture')data={invoice:{id:'fixture',invoiceNumber:'INV-SYNTHETIC-'+kind,issueDate:'2026-01-01',type:f.type,status:f.status,totalHalalas:f.total,subtotalHalalas:f.total-f.vat,vatHalalas:f.vat,paidHalalas:f.paid,creditedHalalas:f.credited,isEInvoice:f.vat>0,buyerNameAr:'مشترٍ وهمي',buyerNameEn:'Synthetic buyer',items:Array.from({length:f.lines||1},(_,i)=>({description:'Synthetic service '+(i+1),quantity:1,unitPriceHalalas:f.lines?1000:f.total-f.vat,vatHalalas:f.lines?150:f.vat,totalHalalas:f.lines?1150:f.total}))}};
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  try{for(const [kind,f] of Object.entries(scenarios)){
   await page.goto(`http://127.0.0.1:31364/print?lang=${locale}&case=${kind}`);const settlement=page.getByTestId('invoice-settlement');await settlement.waitFor();
   if(kind!=='credit')for(const [label,value] of [[locale==='ar'?'المتبقي المستحق للتحصيل':'Remaining collectible',f.due],[locale==='ar'?'رصيد دائن قابل للاسترداد':'Refundable customer credit',f.refundable]])assert.ok((await settlement.getByText(label,{exact:true}).locator('..').innerText()).includes(money(value)));
   const pdf=`${out}/invoice-${kind}-${locale}-${width}.pdf`;await page.pdf({path:pdf,format:'A4',printBackground:true});
   const text=execFileSync('pdftotext',['-layout',pdf,'-'],{encoding:'utf8'}),pages=text.split('\f').filter(p=>p.trim());
   assert.ok(!text.includes('SYNTHETIC-DASHBOARD-OUTSIDE'));
   for(let i=0;i<pages.length;i++){
    const normalized=pages[i].replace(/\p{Cf}/gu,'');
    assert.ok(normalized.includes('INV-SYNTHETIC-'+kind),`Missing document reference on page ${i+1}: ${pdf}`);
    assert.match(normalized,new RegExp('\\b'+(i+1)+'\\s*/\\s*'+pages.length+'\\b'),`Missing page counter on page ${i+1}: ${pdf}\n${normalized.slice(-500)}`);
   }
   if(kind==='long'){
    assert.ok(pages.length>1);for(let i=1;i<=60;i++)assert.equal((text.match(new RegExp('Synthetic service '+i+'(?![0-9])','g'))||[]).length,1,'Each long-invoice line must print once');
   }
   if(locale==='en'&&kind!=='credit')assert.match(text,new RegExp('Refundable customer credit\\s+'+(f.refundable?'4\\.00':'0\\.00')));
   results.push({kind,locale,width,pages:pages.length,pdf:path.basename(pdf),passed:true});
  }assert.deepEqual(errors,[]);}catch(e){await page.screenshot({path:`${out}/failure-${locale}-${width}.png`,fullPage:true}).catch(()=>{});throw e;}finally{await page.close();}
 }
 fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify({passed:results.length,pdfFiles:results.length,totalPages:results.reduce((s,r)=>s+r.pages,0)}));
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
