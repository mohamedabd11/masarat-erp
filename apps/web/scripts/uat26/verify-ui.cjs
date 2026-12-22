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
  '@masarat/firebase': `export const useAuth=()=>({user:{uid:'fixture',agencyId:'fixture',claims:{role:'owner'}},loading:false}); export const getApp=()=>({});`,
  'firebase/auth': `export const getAuth=()=>({currentUser:{getIdToken:async()=> 'local-fixture'}});`,
  '@/providers/SubscriptionProvider': `export const useSubscription=()=>({canAccess:()=>true,isLoading:false});`,
};
async function main() {
  await build({ stdin: { contents: `import React from 'react';import{createRoot}from'react-dom/client';import{InvoiceDetailClient}from'@/components/invoices/InvoiceDetailClient';import{DocumentsSection}from'@/components/ui/DocumentsSection';const locale=new URLSearchParams(location.search).get('lang')||'en';createRoot(document.getElementById('root')).render(location.pathname==='/attachments'?<DocumentsSection entityType="booking" entityId="fixture" locale={locale}/>:<InvoiceDetailClient invoiceId="direct" locale={locale}/>);`, resolveDir: source, sourcefile: 'uat26-fixture.tsx', loader: 'tsx' }, outfile: out + '/fixture.js', bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', tsconfig: source + '/tsconfig.json', logLevel: 'silent', plugins: [{ name: 'isolated', setup(b) { b.onResolve({ filter: /.*/ }, a => stubs[a.path] ? { path: a.path, namespace: 'stub' } : undefined); b.onLoad({ filter: /.*/, namespace: 'stub' }, a => ({ contents: stubs[a.path], loader: 'tsx', resolveDir: source })); } }] });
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
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', async route => {
        const request = route.request(), pathname = new URL(request.url()).pathname;
        if (pathname === '/api/documents/doc/download') {
          assert.equal(request.headers().authorization, 'Bearer local-fixture');
          return route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.7\nFictional download fixture' });
        }
        let data = {};
        if (pathname === '/api/invoices/direct') data = { invoice: { id: 'direct', invoiceNumber: 'INV-DIRECT', bookingId: null, status: 'partial', type: '388', totalHalalas: 27600, paidHalalas: 9200, creditedHalalas: 0, subtotalHalalas: 24000, vatHalalas: 3600, buyerNameEn: 'Acceptance buyer', issueDate: '2026-12-22' } };
        if (pathname === '/api/invoices/direct/payment-plan') data = { plan: { id: 'plan', invoiceId: 'direct', status: 'active', totalAmountHalalas: 27600, remainingHalalas: 18400, numInstallments: 3 }, installments: [1,2,3].map(n => ({ id: String(n), installmentNumber: n, dueDate: `2027-0${n}-01`, amountHalalas: 9200, originalAmountHalalas: 9200, status: n === 1 ? 'paid' : 'pending' })) };
        if (pathname === '/api/documents') data = { uploadAvailable: true, documents: [{ id: 'doc', fileName: 'اختبار.pdf', fileUrl: 'https://fixture.private.blob.vercel-storage.com/fixture/document.pdf', fileSize: 128, mimeType: 'application/pdf', createdAt: '2026-12-22' }] };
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
