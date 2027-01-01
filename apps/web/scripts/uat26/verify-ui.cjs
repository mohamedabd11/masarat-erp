// Real invoice/attachment components with synthetic authentication and API fixtures.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const source = path.resolve(__dirname, '../..'), out = path.resolve(process.argv[2] || '/tmp/masarat-uat26-ui');
fs.mkdirSync(out, { recursive: true });
const req = createRequire(source + '/package.json'), vitestReq = createRequire(req.resolve('vitest/package.json'));
const { build } = createRequire(vitestReq.resolve('vite/package.json'))('esbuild');
const { chromium } = req('@playwright/test');
const stubs = {
  'next-intl': `export const useLocale=()=> new URLSearchParams(location.search).get('lang')||'en'; export const useTranslations=()=>k=>k;`,
  'next/link': `import React from 'react'; export default function Link({children,...props}){return <a {...props}>{children}</a>}`,
  'next/navigation': `export const useRouter=()=>({push:()=>{},refresh:()=>{}}); export const useSearchParams=()=>new URLSearchParams();`,
  '@masarat/firebase': `export const useAuth=()=>({user:{uid:'fixture',agencyId:'fixture',claims:{role:new URLSearchParams(location.search).get('role')||'owner'}},loading:false}); export const getApp=()=>({});`,
  'firebase/auth': `export const getAuth=()=>({currentUser:{getIdToken:async()=> 'local-fixture'}});`,
  '@/providers/SubscriptionProvider': `export const useSubscription=()=>({canAccess:f=>new URLSearchParams(location.search).get('role')!=='agent'||f==='bookings',isLoading:false});`,
};
async function main() {
  await build({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import{InvoiceDetailClient}from'@/components/invoices/InvoiceDetailClient';import{DocumentsSection}from'@/components/ui/DocumentsSection';import{GroupTripsClient}from'@/components/group-trips/GroupTripsClient';import{GroupTripDetailClient}from'@/components/group-trips/GroupTripDetailClient';const locale=new URLSearchParams(location.search).get('lang')||'en';const root=createRoot(document.getElementById('root'));window.fixtureSwitchTrip=id=>root.render(<GroupTripDetailClient locale={locale} tripId={id}/>);root.render(location.pathname==='/groups'?<GroupTripsClient locale={locale}/>:location.pathname==='/group'?<GroupTripDetailClient locale={locale} tripId="trip"/>:location.pathname==='/attachments'?<DocumentsSection entityType="booking" entityId="fixture" locale={locale}/>:<InvoiceDetailClient invoiceId="direct" locale={locale}/>);`, resolveDir: source, sourcefile: 'uat26-fixture.tsx', loader: 'tsx' }, outfile: out + '/fixture.js', bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: source + '/tsconfig.json', logLevel: 'silent', plugins: [{ name: 'isolated', setup(b) { b.onResolve({ filter: /.*/ }, a => stubs[a.path] ? { path: a.path, namespace: 'stub' } : undefined); b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'tsx', resolveDir: source })); } }] });
  const css = fs.readFileSync(process.env.UAT26_CSS || '/tmp/uat26.css', 'utf8');
  const server = http.createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('Content-Type', 'application/javascript'); return response.end(fs.readFileSync(out + '/fixture.js')); }
    const locale = new URL(request.url, 'http://fixture').searchParams.get('lang') || 'en';
    response.setHeader('Content-Type', 'text/html'); response.end(`<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-4"></main><script src="/fixture.js"></script></body></html>`);
  });
  await new Promise(resolve => server.listen(31353, '127.0.0.1', resolve));
  let browser;
  const results = [];
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
    for (const locale of ['ar', 'en']) for (const width of [360, 390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, acceptDownloads: true });
      page.setDefaultTimeout(8000);
      let groupCreated; const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), pathname = new URL(request.url()).pathname;
        if (pathname === '/api/documents/doc/download') {
          assert.equal(request.headers().authorization, 'Bearer local-fixture');
          return route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.7\nFictional download fixture' });
        }
        let data = {};
        if (pathname === '/api/settings') data = {agency:{isVatRegistered:true,vatRate:15}};
        if (pathname === '/api/group-trips') {
          if(request.method()==='POST'){groupCreated=JSON.parse(request.postData());data={trip:{id:'trip'}};}else data={trips:[]};
        }
        if (pathname === '/api/group-trips/trip') data = {trip:{id:'trip',name:'Fixture group',pricePerPersonHalalas:24000,priceIncludesVat:false,status:'open',capacity:null,serviceType:'umrah'},stats:{total:1,confirmed:1,cancelled:0,visaPending:1,visaApplied:0,visaApproved:0,visaRejected:0}};
        if (pathname === '/api/group-trips/trip/members') data = {members:[{id:'member',nameAr:'Fixture member',status:'confirmed',visaStatus:'pending',hasBillingDocument:true,billing:{bookingId:'booking',invoiceId:'group-invoice',invoiceNumber:'INV-GROUP',totalHalalas:27600,paidHalalas:10000,dueHalalas:17600,creditedHalalas:0,refundableCreditHalalas:0}}]};

        if (pathname === '/api/invoices/direct') data = { invoice: { id: 'direct', invoiceNumber: 'INV-DIRECT', bookingId: null, status: 'partial', type: '388', totalHalalas: 27600, paidHalalas: 9200, creditedHalalas: 0, subtotalHalalas: 24000, vatHalalas: 3600, buyerNameEn: 'Acceptance buyer', issueDate: '2026-12-22' } };
        if (pathname === '/api/invoices/direct/payment-plan') data = { plan: { id: 'plan', invoiceId: 'direct', status: 'active', totalAmountHalalas: 27600, remainingHalalas: 18400, numInstallments: 3 }, installments: [1,2,3].map(n => ({ id: String(n), installmentNumber: n, dueDate: `2027-0${n}-01`, amountHalalas: 9200, originalAmountHalalas: 9200, status: n === 1 ? 'paid' : 'pending' })) };
        if (pathname === '/api/documents') data = { uploadAvailable: true, documents: [{ id: 'doc', fileName: 'اختبار.pdf', fileUrl: 'https://fixture.private.blob.vercel-storage.com/fixture/document.pdf', fileSize: 128, mimeType: 'application/pdf', createdAt: '2026-12-22' }] };
        if(pathname.startsWith('/api/group-trips/missing'))return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Not found'})});
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      });
      try {
        await page.goto('http://127.0.0.1:31353/invoice?lang=' + locale);
        await page.getByText('#3', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: locale === 'ar' ? 'دفع' : 'Pay', exact: true }).count(), 2);
        assert.ok(await page.getByText(locale === 'ar' ? 'المسدد/المسوّى:' : 'Paid/settled:', { exact: false }).count() >= 3);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: `${out}/invoice-${locale}-${width}.png`, fullPage: true });
        results.push({ name: 'direct-invoice-schedule', locale, width, passed: true });
        await page.goto('http://127.0.0.1:31353/attachments?lang=' + locale);
        await page.getByTitle(locale === 'ar' ? 'تنزيل' : 'Download').waitFor();
        const downloadEvent = page.waitForEvent('download');
        await page.getByTitle(locale === 'ar' ? 'تنزيل' : 'Download').click();
        const download = await downloadEvent;
        assert.equal(download.suggestedFilename(), 'اختبار.pdf');
        await download.saveAs(`${out}/download-${locale}-${width}.pdf`);
        assert.ok(fs.readFileSync(`${out}/download-${locale}-${width}.pdf`, 'utf8').startsWith('%PDF-'));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: `${out}/attachments-${locale}-${width}.png`, fullPage: true });
        await page.goto('http://127.0.0.1:31353/groups?lang='+locale);
        await page.getByRole('button',{name:locale==='ar'?'رحلة جديدة':'New Trip',exact:true}).click();
        const basis=page.getByLabel(locale==='ar'?'طريقة عرض سعر الفرد':'Per-person price basis',{exact:false});
        assert.equal(await basis.inputValue(),'');
        const create=page.getByRole('button',{name:locale==='ar'?'إنشاء':'Create',exact:true});
        assert.equal(await create.isDisabled(),true);
        await page.locator('form input[type="number"]').nth(1).fill('240');
        await page.locator('form input').first().fill('Fixture explicit VAT');
        await basis.selectOption('inclusive');
        await page.getByText(locale==='ar'?'إجمالي الفرد':'Person total',{exact:false}).waitFor();
        assert.match(await page.getByText(locale==='ar'?'إجمالي الفرد':'Person total',{exact:false}).textContent(),/240/);
        await basis.selectOption('exclusive');
        assert.match(await page.getByText(locale==='ar'?'إجمالي الفرد':'Person total',{exact:false}).textContent(),/276/);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await page.screenshot({path:`${out}/group-price-${locale}-${width}.png`,fullPage:true});
        await create.click();
        await page.waitForFunction(()=>!document.querySelector('form'));
        assert.equal(groupCreated.priceIncludesVat,false); assert.equal(groupCreated.pricePerPersonHalalas,24000);
        results.push({name:'explicit-group-price-choice',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31353/group?lang='+locale);
        await page.getByRole('link',{name:'INV-GROUP',exact:true}).waitFor();
        await page.getByRole('button',{name:locale==='ar'?'تسجيل دفعة':'Record payment',exact:true}).waitFor();
        assert.ok(await page.getByText(locale==='ar'?'صافي المحصل':'Net collected',{exact:true}).count());
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await page.screenshot({path:`${out}/group-member-${locale}-${width}.png`,fullPage:true});
        results.push({name:'member-balances-and-payment-entry',locale,width,passed:true});
        await page.evaluate(()=>window.fixtureSwitchTrip('missing'));
        await page.getByText(locale==='ar'?'الرحلة غير موجودة':'Trip not found',{exact:true}).waitFor();
        assert.equal(await page.getByRole('link',{name:'INV-GROUP',exact:true}).count(),0);
        results.push({name:'trip-change-clears-previous-financial-data',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31353/group?lang='+locale+'&role=agent');
        await page.getByText('Fixture member',{exact:true}).waitFor();
        assert.equal(await page.getByRole('link',{name:'INV-GROUP',exact:true}).count(),0);
        assert.equal(await page.getByText(locale==='ar'?'صافي المحصل':'Net collected',{exact:true}).count(),0);
        results.push({name:'operational-member-finance-hidden',locale,width,passed:true});
        assert.deepEqual(errors, []);
        results.push({ name: 'authenticated-attachment-download', locale, width, passed: true });
      } catch (error) { await page.screenshot({ path: `${out}/failure-${locale}-${width}.png`, fullPage: true }); throw error; }
      finally { await page.close(); }
    }
    fs.writeFileSync(out + '/results.json', JSON.stringify(results, null, 2));
    console.log(JSON.stringify({ checks: results.length, passed: results.every(row => row.passed) }));
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
