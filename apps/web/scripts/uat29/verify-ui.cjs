// Real invoice/attachment components with synthetic authentication and API fixtures.
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const source = path.resolve(__dirname, '../..'), out = path.resolve(process.argv[2] || '/tmp/masarat-uat29-ui');
fs.mkdirSync(out, { recursive: true });
const req = createRequire(source + '/package.json'), vitestReq = createRequire(req.resolve('vitest/package.json'));
const { build } = createRequire(vitestReq.resolve('vite/package.json'))('esbuild');
const { chromium } = req('@playwright/test');
const stubs = {
  'next-intl': `export const useLocale=()=> new URLSearchParams(location.search).get('lang')||'en'; export const useTranslations=()=>k=>k;`,
  'next/link': `import React from 'react'; export default function Link({children,...props}){return <a {...props}>{children}</a>}`,
  'next/navigation': `export const useRouter=()=>({push:()=>{},refresh:()=>{}}); export const useSearchParams=()=>new URLSearchParams(location.search); export const usePathname=()=>location.pathname;`,
  '@masarat/firebase': `export const useAuth=()=>({user:{uid:'fixture',agencyId:'fixture',claims:{role:new URLSearchParams(location.search).get('role')||'owner'}},loading:false}); export const getApp=()=>({});`,
  'firebase/auth': `export const getAuth=()=>({currentUser:{getIdToken:async()=> 'local-fixture'}});`,
  '@/providers/SubscriptionProvider': `export const useSubscription=()=>({canAccess:f=>new URLSearchParams(location.search).get('role')!=='agent'||f==='bookings',isLoading:false});`,
};
async function main() {
  await build({ stdin: { contents: `import React from 'react';import{useReportsData}from'@/hooks/useReportsData';function TypesFixture(){const d=useReportsData('fixture');return <ul>{d.typeMix.map(x=><li key={x.type}>{new URLSearchParams(location.search).get('lang')==='ar'?x.nameAr:x.nameEn}</li>)}</ul>}import{ProcessPaymentModal}from'@/components/bookings/ProcessPaymentModal';import{BookingsClient}from'@/components/bookings/BookingsClient';import{CurrenciesClient}from'@/components/currencies/CurrenciesClient';import NewBooking from '@/app/[locale]/(dashboard)/bookings/new/page';import Voucher from '@/app/[locale]/(dashboard)/bookings/[id]/print/page';import Help from '@/app/[locale]/(dashboard)/help/page';import{createRoot}from'react-dom/client';import{InvoiceDetailClient}from'@/components/invoices/InvoiceDetailClient';import{DocumentsSection}from'@/components/ui/DocumentsSection';import{GroupTripsClient}from'@/components/group-trips/GroupTripsClient';import{GroupTripDetailClient}from'@/components/group-trips/GroupTripDetailClient';const locale=new URLSearchParams(location.search).get('lang')||'en';const root=createRoot(document.getElementById('root'));window.fixtureSwitchTrip=id=>root.render(<GroupTripDetailClient locale={locale} tripId={id}/>);root.render(location.pathname==='/report-types'?<TypesFixture/>:location.pathname==='/pay'?<ProcessPaymentModal agencyId="fixture" invoiceId="direct" remainingDueHalalas={24000} onClose={()=>{}}/>:location.pathname==='/bookings'?<BookingsClient locale={locale}/>:location.pathname==='/new'?<NewBooking/>:location.pathname==='/fx'?<CurrenciesClient locale={locale}/>:location.pathname==='/voucher'?<Voucher params={{locale,id:'fixture'}}/>:location.pathname==='/help'?<Help/>:location.pathname==='/groups'?<GroupTripsClient locale={locale}/>:location.pathname==='/group'?<GroupTripDetailClient locale={locale} tripId="trip"/>:location.pathname==='/attachments'?<DocumentsSection entityType="booking" entityId="fixture" locale={locale}/>:<InvoiceDetailClient invoiceId="direct" locale={locale}/>);`, resolveDir: source, sourcefile: 'uat26-fixture.tsx', loader: 'tsx' }, outfile: out + '/fixture.js', bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: source + '/tsconfig.json', logLevel: 'silent', plugins: [{ name: 'isolated', setup(b) { b.onResolve({ filter: /.*/ }, a => stubs[a.path] ? { path: a.path, namespace: 'stub' } : undefined); b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'tsx', resolveDir: source })); } }] });
  const css = fs.readFileSync(process.env.UAT26_CSS || '/tmp/uat26.css', 'utf8');
  const server = http.createServer((request, response) => {
    if (request.url === '/fixture.js') { response.setHeader('Content-Type', 'application/javascript'); return response.end(fs.readFileSync(out + '/fixture.js')); }
    const locale = new URL(request.url, 'http://fixture').searchParams.get('lang') || 'en';
    response.setHeader('Content-Type', 'text/html'); response.end(`<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><main id="root" class="p-4"></main><script src="/fixture.js"></script></body></html>`);
  });
  await new Promise(resolve => server.listen(31359, '127.0.0.1', resolve));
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
        if(pathname==='/api/payments/record'){
          if(request.headers()['x-masarat-delivery']==='prepare') data={generation:'a'.repeat(64),requiresReview:false};
          else data={success:true,paymentId:'fixture-receipt',receiptNumber:'RCT-FIXTURE',remainingDueHalalas:14000,invoiceStatus:'partial'};
        }
        if(pathname==='/api/banking/accounts') data={accounts:[]};
        if(pathname==='/api/banking') data={accounts:[],transactions:[],rates:[{id:'zar',fromCurrency:'ZAR',toCurrency:'SAR',rate:2000,buyRate:1900,sellRate:2100,isActive:true,effectiveDate:'2026-12-23',createdAt:'2026-12-23'}]};
        if(pathname==='/api/bookings'){
          const u=new URL(request.url()),q=u.searchParams.get('q'),page=Number(u.searchParams.get('page')||1);
          let all=Array.from({length:51},(_,n)=>({id:'b'+n,bookingNumber:n===0?'BK-OLD':'BK-'+n,serviceType:n===0?'flight_hotel':'transfer',status:'confirmed',createdAt:'2026-12-23',totalPriceHalalas:10000,paidHalalas:0,hasInvoice:true,invoiceStatus:'issued',invoiceTotalHalalas:10000,invoicePaidHalalas:0}));
          if(q) all=all.filter(x=>x.bookingNumber.includes(q));
          data={bookings:all.slice((page-1)*50,page*50),pagination:{page,pageSize:50,total:all.length,totalPages:Math.ceil(all.length/50)},summary:{total:all.length,revenueHalalas:all.length*10000,paidHalalas:0,statusCounts:{confirmed:all.length,draft:0,completed:0,cancelled:0}}};
        }
        if(pathname==='/api/bookings/fixture') {
          const serviceType = new URL(page.url()).searchParams.get('service') || 'flight_hotel';
          const flight = serviceType !== 'hotel';
          const hotel = serviceType !== 'flight';
          data = {booking:{bookingNumber:'BK-VOUCHER',customerName:{ar:'عميل وهمي',en:'Fixture buyer'},serviceType,
            status:'confirmed',createdAt:'2026-12-23',currency:'SAR',totalPriceHalalas:24000,pricing:{vatAmount:0},
            details:{...(flight ? {fromCity:'Riyadh',toCity:'Jeddah',airline:'Fixture air',pnr:'PNR-DEMO'} : {}),
              ...(hotel ? {hotelName:'Fixture hotel',hotelCheckIn:'2026-12-24',hotelCheckOut:'2026-12-25',
                roomType:'Double room',boardType:'Breakfast'} : {}),costPriceHalalas:999999}}};
        }
        if(pathname==='/api/bookings/fixture/passengers')data={passengers:[{id:'traveler',nameAr:'PDF Traveler',nameEn:'PDF Traveler'}]};

        if (pathname === '/api/settings') data = {agency:{isVatRegistered:true,vatRate:15,nameAr:'وكالة وهمية',nameEn:'Fixture agency',contactEmail:'agency-contact@example.invalid',contactPhone:'+966500000000',contactHours:'9–5'}};
        if (pathname === '/api/group-trips') {
          if(request.method()==='POST'){groupCreated=JSON.parse(request.postData());data={trip:{id:'trip'}};}else data={trips:[]};
        }
        if (pathname === '/api/group-trips/trip') data = {trip:{id:'trip',name:'Fixture group',pricePerPersonHalalas:24000,priceIncludesVat:false,status:'open',capacity:null,serviceType:'umrah'},stats:{total:1,confirmed:1,cancelled:0,visaPending:1,visaApplied:0,visaApproved:0,visaRejected:0}};
        if (pathname === '/api/group-trips/trip/members') data = {members:[{id:'member',nameAr:'Fixture member',status:'confirmed',visaStatus:'pending',hasBillingDocument:true,billing:{bookingId:'booking',invoiceId:'group-invoice',invoiceNumber:'INV-GROUP',totalHalalas:27600,paidHalalas:10000,dueHalalas:17600,creditedHalalas:0,refundableCreditHalalas:0}}]};

        if (pathname === '/api/group-trips/trip/members') data.members.push({id:'unbilled',nameAr:'Unbilled member',status:'confirmed',visaStatus:'pending',hasBillingDocument:false});
        if (pathname === '/api/invoices/direct') data = { invoice: { id: 'direct', invoiceNumber: 'INV-DIRECT', bookingId: null, status: 'partial', type: '388', totalHalalas: 27600, paidHalalas: 9200, creditedHalalas: 0, subtotalHalalas: 24000, vatHalalas: 3600, buyerNameEn: 'Acceptance buyer', issueDate: '2026-12-22' } };
        if (pathname === '/api/invoices/direct/payment-plan') data = { plan: { id: 'plan', invoiceId: 'direct', status: 'active', totalAmountHalalas: 27600, remainingHalalas: 18400, numInstallments: 3 }, installments: [1,2,3].map(n => ({ id: String(n), installmentNumber: n, dueDate: `2027-0${n}-01`, amountHalalas: 9200, originalAmountHalalas: 9200, status: n === 1 ? 'paid' : 'pending' })) };
        if (pathname === '/api/documents') data = { uploadAvailable: true, documents: [{ id: 'doc', fileName: 'اختبار.pdf', fileUrl: 'https://fixture.private.blob.vercel-storage.com/fixture/document.pdf', fileSize: 128, mimeType: 'application/pdf', createdAt: '2026-12-22' }] };
        if(pathname.startsWith('/api/group-trips/missing'))return route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({error:'Not found'})});
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      });
      try {
        await page.goto('http://127.0.0.1:31359/invoice?lang=' + locale);
        await page.getByText('#3', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: locale === 'ar' ? 'دفع' : 'Pay', exact: true }).count(), 2);
        assert.ok(await page.getByText(locale === 'ar' ? 'المسدد/المسوّى:' : 'Paid/settled:', { exact: false }).count() >= 3);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: `${out}/invoice-${locale}-${width}.png`, fullPage: true });
        results.push({ name: 'direct-invoice-schedule', locale, width, passed: true });
        const creditLabel = locale === 'ar' ? 'إشعار دائن' : 'Credit Note';
        await page.getByRole('button', { name: creditLabel, exact: true }).waitFor();
        await page.goto('http://127.0.0.1:31359/invoice?lang=' + locale + '&role=accountant');
        await page.getByText('#3', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: creditLabel, exact: true }).count(), 0);
        results.push({name:'credit-note-action-matches-role',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/attachments?lang=' + locale);
        await page.getByTitle(locale === 'ar' ? 'تنزيل' : 'Download').waitFor();
        const downloadEvent = page.waitForEvent('download');
        await page.getByTitle(locale === 'ar' ? 'تنزيل' : 'Download').click();
        const download = await downloadEvent;
        assert.equal(download.suggestedFilename(), 'اختبار.pdf');
        await download.saveAs(`${out}/download-${locale}-${width}.pdf`);
        assert.ok(fs.readFileSync(`${out}/download-${locale}-${width}.pdf`, 'utf8').startsWith('%PDF-'));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.screenshot({ path: `${out}/attachments-${locale}-${width}.png`, fullPage: true });
        await page.goto('http://127.0.0.1:31359/groups?lang='+locale);
        await page.getByRole('button',{name:locale==='ar'?'رحلة جديدة':'New Trip',exact:true}).click();
        const basis=page.getByLabel(locale==='ar'?'طريقة عرض سعر الفرد':'Per-person price basis',{exact:false});
        assert.equal(await basis.inputValue(),'');
        assert.equal(await page.getByLabel(locale==='ar'?'نوع المجموعة':'Group type',{exact:false}).inputValue(),'');
        const create=page.getByRole('button',{name:locale==='ar'?'إنشاء':'Create',exact:true});
        assert.equal(await create.isDisabled(),true);
        await page.locator('form input[type="number"]').nth(1).fill('240');
        await page.locator('form input').first().fill('Fixture explicit VAT');
        await page.getByLabel(locale==='ar'?'نوع المجموعة':'Group type',{exact:false}).selectOption('other');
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
        await page.goto('http://127.0.0.1:31359/group?lang='+locale);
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
        await page.goto('http://127.0.0.1:31359/group?lang='+locale+'&role=agent');
        await page.getByText('Fixture member',{exact:true}).waitFor();
        assert.equal(await page.getByRole('link',{name:'INV-GROUP',exact:true}).count(),0);
        assert.equal(await page.getByText(locale==='ar'?'صافي المحصل':'Net collected',{exact:true}).count(),0);
        results.push({name:'operational-member-finance-hidden',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/group?lang='+locale);
        await page.getByRole('button',{name:(locale==='ar'?'تعديل العضو':'Edit member')+': Fixture member',exact:true}).waitFor();
        await page.getByRole('button',{name:(locale==='ar'?'حذف العضو':'Delete member')+': Unbilled member',exact:true}).waitFor();
        await page.getByRole('button',{name:(locale==='ar'?'تحديد العضو':'Select member')+': Fixture member',exact:true}).waitFor();
        results.push({name:'named-member-actions',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/pay?lang='+locale);
        await page.getByLabel(locale==='ar'?'المبلغ (ريال)':'Amount (SAR)',{exact:false}).fill('100');
        await page.getByLabel(locale==='ar'?'طريقة الدفع':'Payment Method',{exact:false}).selectOption('cash');
        await page.getByRole('button',{name:locale==='ar'?'تسجيل الدفعة':'Record Payment',exact:true}).click();
        await page.getByText(locale==='ar'?'تم تسجيل الدفعة بنجاح':'Payment Recorded Successfully',{exact:true}).waitFor();
        assert.match(await page.getByText(locale==='ar'?'المبلغ المتبقي':'Remaining Due',{exact:true}).locator('..').textContent(),/140\.00/);
        results.push({name:'payment-success-updates-remaining-with-old-parent-props',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/bookings?lang='+locale);
        await page.getByRole('button',{name:locale==='ar'?'تحميل المزيد':'Load more',exact:true}).click();
        await page.locator('a[href="/'+locale+'/bookings/b50"]:visible').first().waitFor();
        assert.equal(await page.getByRole('button',{name:locale==='ar'?'تحميل المزيد':'Load more',exact:true}).count(),0);
        await page.getByPlaceholder(locale==='ar'?'ابحث بالاسم أو رقم الحجز...':'Search by name or booking #...',{exact:true}).fill('BK-OLD');
        await page.waitForFunction(()=>document.querySelectorAll('a[href$="/bookings/b1"]').length===0);
        await page.locator('a[href="/'+locale+'/bookings/b0"]:visible').first().waitFor();
        assert.equal(await page.getByText('flight_hotel',{exact:true}).count(),0);
        assert.equal(await page.getByText('transfer',{exact:true}).count(),0);
        assert.ok(await page.getByText(locale==='ar'?'غير مدفوع':'Unpaid',{exact:true}).count());
        results.push({name:'real-hook-paging-search-and-unpaid-label',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/bookings?lang='+locale+'&role=viewer');
        await page.locator('a[href="/'+locale+'/bookings/b0"]:visible').first().waitFor();
        assert.equal(await page.locator('a[href$="/bookings/new"]').count(),0);
        await page.goto('http://127.0.0.1:31359/new?lang='+locale+'&role=viewer');
        await page.getByRole('alert').waitFor();assert.equal(await page.locator('form').count(),0);
        results.push({name:'viewer-cannot-enter-booking-wizard',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/voucher?lang='+locale);
        await page.getByText('PNR-DEMO',{exact:true}).waitFor();
        for(const text of ['Double room','Breakfast','Riyadh','Jeddah','Fixture air']) assert.ok(await page.getByText(text,{exact:true}).count());
        assert.equal(await page.getByText('999999',{exact:false}).count(),0);
        assert.equal(await page.locator('a[href$="/bookings/null"]').count(),0);
        await page.screenshot({path:`${out}/voucher-${locale}-${width}.png`,fullPage:true});
        results.push({name:'composite-voucher-operational-fields-without-costs',locale,width,passed:true});
        if (width === 390) for (const service of ['flight', 'hotel', 'flight_hotel']) {
          await page.goto('http://127.0.0.1:31359/voucher?lang=' + locale + '&service=' + service);
          await page.getByText('PDF Traveler', { exact: true }).waitFor();
          const pdf = `${out}/voucher-${service}-${locale}.pdf`;
          await page.pdf({ path: pdf, format: 'A4', printBackground: true });
          assert.equal(fs.readFileSync(pdf).subarray(0, 5).toString(), '%PDF-');
          const printable = execFileSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' });
          for (const field of ['BK-VOUCHER', 'PDF Traveler']) assert.ok(printable.includes(field), printable);
          assert.equal(printable.includes('PNR-DEMO'), service !== 'hotel');
          assert.equal(printable.includes('Fixture air'), service !== 'hotel');
          assert.equal(printable.includes('Fixture hotel'), service !== 'flight');
          assert.equal(printable.includes('Breakfast'), service !== 'flight');
          assert.ok(!printable.includes('999999'));
          results.push({name:'printed-booking-pdf-'+service,locale,width,passed:true});
        }
        await page.goto('http://127.0.0.1:31359/fx?lang='+locale);
        await page.getByRole('button',{name:locale==='ar'?'تحويل العملات':'Currency Converter',exact:true}).click();
        await page.locator('select').first().selectOption('SAR');
        await page.locator('select').nth(1).selectOption('ZAR');
        await page.getByText('476.1905',{exact:true}).waitFor();await page.getByText('526.3158',{exact:true}).waitFor();
        await page.locator('select').first().selectOption('ZAR');await page.locator('select').nth(1).selectOption('SAR');
        await page.getByText('19.00',{exact:true}).waitFor();await page.getByText('21.00',{exact:true}).waitFor();
        results.push({name:'bid-ask-spread-both-directions',locale,width,passed:true});
        await page.goto('http://127.0.0.1:31359/help?lang='+locale);
        await page.getByRole('link',{name:'agency-contact@example.invalid',exact:true}).waitFor();
        await page.getByText('9–5',{exact:true}).waitFor();
        results.push({name:'staff-help-agency-contact',locale,width,passed:true});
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
