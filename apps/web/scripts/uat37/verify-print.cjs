// Actual print page with synthetic full seller/buyer data, logo and decodable QR.
// Runs locally without live authentication or writes. Screen and paper are tested independently.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const source=path.resolve(__dirname,'../..'),req=createRequire(source+'/package.json'),vr=createRequire(req.resolve('vitest/package.json'));
const {build}=createRequire(vr.resolve('vite/package.json'))('esbuild'),{chromium}=req('@playwright/test'),QRCode=req('qrcode');
const out=path.resolve(process.argv[2]||'/workspace/uat37-fixes/print-dark');fs.mkdirSync(out,{recursive:true});
const stubs={
 'next-intl':`export const useLocale=()=>new URLSearchParams(location.search).get('lang')||'en';`,
 '@masarat/firebase':`const user={uid:'fixture',agencyId:'fixture',claims:{role:'owner'}};export const useAuth=()=>({user,loading:false});export const getApp=()=>({});`,
 'firebase/auth':`export const getAuth=()=>({currentUser:{getIdToken:async()=> 'synthetic-local'}});`,
};
const scenarios={
 'long-commercial-credit':{total:6000,vat:0,paid:0,credited:0,due:0,refundable:0,type:'381',status:'issued',lines:60},
 'long-commercial':{total:6000,vat:0,paid:0,credited:6000,due:0,refundable:0,type:'380',status:'credit_noted',lines:60},
 paid:{total:12000,vat:0,paid:12000,credited:0,due:0,refundable:0,type:'380',status:'paid'},
 partial:{total:1150,vat:150,paid:400,credited:0,due:750,refundable:0,type:'388',status:'partial'},
 credit:{total:1150,vat:150,paid:0,credited:0,due:0,refundable:0,type:'381',status:'issued'},
 long:{total:69000,vat:9000,paid:400,credited:0,due:68600,refundable:0,type:'388',status:'partial',lines:60},
 'credit-before':{total:1000,vat:0,paid:400,credited:1000,due:0,refundable:400,type:'380',status:'credit_noted'},
 'credit-after':{total:1000,vat:0,paid:0,credited:1000,refunded:400,due:0,refundable:0,type:'380',status:'credit_noted'},
 large:{total:123456789,vat:0,paid:0,credited:0,due:123456789,refundable:0,type:'380',status:'issued'},
 'large-tax':{total:115000000,vat:15000000,paid:0,credited:0,due:115000000,refundable:0,type:'380',status:'issued',b2b:true},
};
for(const key of Object.keys(scenarios))if(!['partial','long','long-commercial','long-commercial-credit'].includes(key))delete scenarios[key];
const seller={nameAr:'وكالة مسارات الاصطناعية للسفر والسياحة وخدمات الأعمال',nameEn:'Synthetic Masarat Travel Tourism and Business Services Agency',isVatRegistered:true,vatNumber:'300000000000003',crNumber:'1010000000',city:'الرياض — حي الاختبار، شارع الأعمال، مبنى 1234، 12345',phone:'+966500000000',contactEmail:'acceptance@example.invalid'};
const logo='data:image/svg+xml;base64,'+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="288" height="128"><rect width="288" height="128" fill="white"/><circle cx="45" cy="64" r="28" fill="#0284c7"/><text x="85" y="74" font-size="25" fill="#0f172a">MASARAT TEST</text></svg>').toString('base64');
const money=n=>(n/100).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
async function main(){
 const qrs={};for(const [kind,f] of Object.entries(scenarios)){if(!f.vat)continue;const fields=[seller.nameAr,seller.vatNumber,'2026-12-23T11:13:51+03:00',(f.total/100).toFixed(2),(f.vat/100).toFixed(2)];const tlv=Buffer.concat(fields.map((text,i)=>{const b=Buffer.from(text);return Buffer.concat([Buffer.from([i+1,b.length]),b]);})).toString('base64');qrs[kind]={dataUrl:await QRCode.toDataURL(tlv,{errorCorrectionLevel:'M',margin:4,scale:6}),fields,tlv};}
 fs.writeFileSync(out+'/qr-expectations.json',JSON.stringify(qrs,null,2));
 await build({stdin:{contents:`import React from'react';import{createRoot}from'react-dom/client';import Print from'@/app/[locale]/(dashboard)/invoices/[id]/print/page';createRoot(document.getElementById('root')).render(<Print params={{locale:new URLSearchParams(location.search).get('lang')||'en',id:'fixture'}}/>);`,resolveDir:source,sourcefile:'uat33-print.tsx',loader:'tsx'},outfile:out+'/fixture.js',bundle:true,platform:'browser',format:'iife',jsx:'automatic',tsconfig:source+'/tsconfig.json',logLevel:'silent',plugins:[{name:'synthetic',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'tsx',resolveDir:source}));}}]});
 const css=fs.readFileSync(process.env.UAT33_CSS||'/workspace/uat36-work/fixture.css','utf8');
 const server=http.createServer((r,s)=>{if(r.url==='/fixture.js'){s.setHeader('content-type','application/javascript');return s.end(fs.readFileSync(out+'/fixture.js'));}const lang=new URL(r.url,'http://local').searchParams.get('lang')||'en';s.setHeader('content-type','text/html');s.end(`<html data-theme="${process.env.CHECK_THEME||'dark'}" lang="${lang}" dir="${lang==='ar'?'rtl':'ltr'}"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body><aside class="sr-only">SYNTHETIC-OUTSIDE-INVOICE</aside><main id="root" class="p-3"></main><script src="/fixture.js"></script></body></html>`);});
 await new Promise(resolve=>server.listen(31364,'127.0.0.1',resolve));let browser;const results=[],screens=[];
 try{browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
 for(const locale of ['ar','en']){
  const page=await browser.newPage({viewport:{width:1280,height:1000}});page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{const p=new URL(route.request().url()).pathname,kind=new URL(page.url()).searchParams.get('case'),f=scenarios[kind];assert.equal(route.request().method(),'GET');let data;
   if(p==='/api/settings')data={agency:{...seller,logoUrl:logo,isVatRegistered:f.vat>0}};
   else if(p==='/api/invoices/fixture/qr')data={dataUrl:qrs[kind]?.dataUrl};
   else if(p==='/api/invoices/fixture')data={invoice:{id:'fixture',invoiceNumber:'INV-SYNTHETIC-'+kind,issueDate:'2026-12-23',dueDate:'2027-01-15',type:f.type,status:f.status,totalHalalas:f.total,subtotalHalalas:f.total-f.vat,vatHalalas:f.vat,paidHalalas:f.paid,creditedHalalas:f.credited,refundedHalalas:f.refunded||0,isEInvoice:f.vat>0,zatcaQr:f.vat?'synthetic-tlv':null,buyerNameAr:'شركة العميل الاصطناعي لاختبار المستندات',buyerNameEn:'Synthetic Document Acceptance Customer Company',buyerPhone:'+966500000001',buyerVatNumber:f.b2b?'310123456700003':null,buyerAddress:f.b2b?{buildingNumber:'1234',streetName:'Business Street',district:'Test district',city:'Riyadh',postalCode:'12345',countryCode:'SA'}:null,originalInvoiceNumber:f.type==='381'?'INV-ORIGINAL-SYNTHETIC':undefined,notes:f.type==='381'?'تصحيح الخدمة الاصطناعية — Synthetic service correction':'بيانات اختبار اصطناعية فقط — Synthetic acceptance data only.',items:Array.from({length:f.lines||1},(_,i)=>({description:kind==='partial'?'Synthetic service 1 — Extended mixed-language description with itinerary, transport details and customer instructions. وصف مختلط طويل لاختبار التفاف النص داخل عموده دون ضغط الكمية أو الإجمالي.':'Synthetic service '+(i+1),quantity:1,unitPriceHalalas:f.lines?(f.total-f.vat)/f.lines:f.total-f.vat,vatHalalas:f.lines?f.vat/f.lines:f.vat,totalHalalas:f.lines?f.total/f.lines:f.total}))}};
   else throw Error('Unrecognized fixture request: '+p);
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  try{for(const [kind,f] of Object.entries(scenarios)){
   await page.goto(`http://127.0.0.1:31364/print?lang=${locale}&case=${kind}`);const settlement=page.getByTestId('invoice-settlement');await settlement.waitFor();await page.locator('#printable-invoice img').evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
   const text=await settlement.innerText();assert(!text.includes('when document was fetched')&&!text.includes('حالة التسوية عند جلب المستند'));
   if(f.type==='381')assert.match(text,locale==='ar'?/لا يمثل مطالبة تحصيل/:/not a collection demand/);
   else {assert(text.includes(money(f.paid)));assert(text.includes(money(f.due)));assert.equal(await settlement.getByText(locale==='ar'?'رصيد قابل للاسترداد':'Refundable credit',{exact:true}).count(),f.refundable>0?1:0);assert.equal(await settlement.getByText(locale==='ar'?'تخفيض بإشعار دائن':'Credit note reduction',{exact:true}).count(),f.credited>0?1:0);if(f.refunded)assert(text.includes(money(f.refunded)));}
   for(const paper of ['A4','Letter']){
    const pdf=`${out}/invoice-${kind}-${locale}-${paper}.pdf`;await page.pdf({path:pdf,format:paper,printBackground:true,preferCSSPageSize:true});
    const plain=execFileSync('pdftotext',['-layout',pdf,'-'],{encoding:'utf8'}),pages=plain.split('\f').filter(p=>p.trim());assert(!plain.includes('SYNTHETIC-OUTSIDE-INVOICE'));
    for(let i=0;i<pages.length;i++){const normalized=pages[i].replace(/\p{Cf}/gu,'');assert(normalized.includes('INV-SYNTHETIC-'+kind));assert.match(normalized,new RegExp('\\b'+(i+1)+'\\s*/\\s*'+pages.length+'\\b'));}
    if(kind.startsWith('long')){assert(pages.length>1);for(let i=1;i<=60;i++)assert.equal((plain.match(new RegExp('Synthetic service '+i+'(?![0-9])','g'))||[]).length,1);}
    else assert.equal(pages.length,1,`${kind} ${locale} ${paper}: short invoice must be one page`);
    results.push({kind,locale,paper,pages:pages.length,pdf:path.basename(pdf),passed:true});
   }
  }
  for(const width of [360,390,430,1280]){await page.setViewportSize({width,height:1000});await page.goto(`http://127.0.0.1:31364/print?lang=${locale}&case=partial`);await page.getByTestId('invoice-settlement').waitFor();await page.locator('#printable-invoice img').evaluateAll(images=>Promise.all(images.map(img=>img.decode())));assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal document overflow');const box=await page.locator('#printable-invoice').boundingBox();assert(box&&box.x>=0&&box.x+box.width<=width+.5);await page.screenshot({path:`${out}/screen-${locale}-${width}.png`,fullPage:true});screens.push({locale,width,noHorizontalOverflow:true});}
  assert.deepEqual(errors,[]);
  }catch(e){await page.screenshot({path:`${out}/failure-${locale}.png`,fullPage:true}).catch(()=>{});throw e;}finally{await page.close();}
 }
 fs.writeFileSync(out+'/results.json',JSON.stringify(results,null,2));fs.writeFileSync(out+'/screen-results.json',JSON.stringify(screens,null,2));console.log(JSON.stringify({pdfFiles:results.length,totalPages:results.reduce((s,r)=>s+r.pages,0),screenChecks:screens.length,fullSyntheticSellerLogoQr:true}));
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
