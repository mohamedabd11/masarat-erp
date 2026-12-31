const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createRequire } = require('node:module');

const source = path.resolve(__dirname, '../..');
const req = createRequire(path.join(source, 'package.json'));
const vite = createRequire(req.resolve('vitest/package.json')).resolve('vite/package.json');
const { build } = createRequire(vite)('esbuild');
const { chromium } = req('@playwright/test');
const out = path.resolve(process.argv[2]);
const stubs = {
  '@masarat/firebase': `const agencyId=new URLSearchParams(location.search).get('agency');
    export const useAuth=()=>({user:{uid:agencyId+'-user',agencyId,claims:{role:'accountant'}},loading:false});
    export const getApp=()=>({});`,
  'firebase/auth': `const auth={currentUser:{uid:new URLSearchParams(location.search).get('agency')+'-user',getIdToken:async()=> 'synthetic'}};
    export const getAuth=()=>auth;`,
  'next-intl': `export const useLocale=()=>new URLSearchParams(location.search).get('lang');`,
  'next/link': `import React from 'react'; export default function Link(props){return <a {...props}/>}`,
};
const entry = `import React from'react';import{createRoot}from'react-dom/client';
  import{SubscriptionProvider}from'@/providers/SubscriptionProvider';
  import Draft from'@/app/[locale]/(dashboard)/reports/financial-statements/page';
  createRoot(document.getElementById('root')).render(<SubscriptionProvider><Draft/></SubscriptionProvider>);`;

function statement(period, opening, movement) {
  const closing = opening + movement;
  const cashLine = { code: '1100', nameAr: 'النقد', nameEn: 'Cash', balance: closing };
  const equityLine = { code: '3100', nameAr: 'رأس المال', nameEn: 'Capital', balance: opening };
  return { period,
    position: {
      assetGroups: [{ key: 'current_asset', total: closing, entries: [cashLine] }], liabilityGroups: [],
      equityRows: [equityLine], totalAssets: closing, totalLiabilities: 0, totalEquity: closing,
      totalLiabilitiesAndEquity: closing, difference: 0, balanced: true,
    },
    income: { revenueGroups: [], expenseGroups: [], grossProfit: movement, netIncome: movement, totalRevenue: movement, totalExpenses: 0 },
    cash: { opening, closing, operating: { total: movement }, investing: { total: 0 }, financing: { total: 0 },
      netCashChange: movement, exchangeRateEffect: 0, ledgerDifference: 0, isReconciled: true },
    equity: { rows: [{ code: 'unclosed-result', nameAr: 'نتيجة الفترة', nameEn: 'Period result', opening: 0,
      periodResult: movement, closingTransfer: 0, pendingClassification: 0, closing: movement }],
      totals: { opening, periodResult: movement, closingTransfer: 0, pendingClassification: 0, closing },
      difference: 0, resultDifference: 0, classificationPending: false },
  };
}

async function main() {
  const css = fs.readFileSync(path.join(out, 'fixture.css'), 'utf8');
  const bundle = path.join(out, 'fixture.js');
  await build({ stdin: { contents: entry, resolveDir: source, sourcefile: 'draft.tsx', loader: 'tsx' }, outfile: bundle,
    bundle: true, platform: 'browser', jsx: 'automatic', tsconfig: path.join(source, 'tsconfig.json'), logLevel: 'silent',
    define: { 'process.env': JSON.stringify({ NODE_ENV: 'development' }) },
    plugins: [{ name: 'fixture-modules', setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path: key }) => key in stubs ? { path: key, namespace: 'fixture' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: key }) => ({ contents: stubs[key], loader: 'tsx', resolveDir: source }));
    } }],
  });
  const server = http.createServer((request, response) => {
    if (request.url === '/fixture.js') {
      response.setHeader('Content-Type', 'application/javascript');
      return response.end(fs.readFileSync(bundle));
    }
    const lang = new URL(request.url, 'http://local').searchParams.get('lang');
    response.end(`<!doctype html><html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><head>
      <meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head>
      <body><main class="p-4" id="root"></main><script src="/fixture.js"></script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  const results = [];
  try {
    browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
    for (const lang of ['ar', 'en']) for (const width of [360, 1536]) {
      const ar = lang === 'ar', agency = ar ? 'A' : 'B';
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route(/^https:\/\//, route => route.abort());
      await page.route('**/api/**', async route => {
        const request = route.request(), url = new URL(request.url());
        assert.equal(request.method(), 'GET');
        const user = { uid: agency + '-user', role: 'accountant', agencyId: agency };
        if (url.pathname === '/api/settings') return route.fulfill({ json: { agency: {
          nameAr: 'وكالة ' + agency, nameEn: 'Agency ' + agency, plan: 'active', subscriptionStatus: 'active',
        }, user, overrides: [] } });
        if (url.pathname === '/api/reports/access') return route.fulfill({ json: user });
        assert.equal(url.pathname, '/api/reports/financial-statements');
        const period = { from: url.searchParams.get('from'), to: url.searchParams.get('to') };
        const comparisonPeriod = { from: url.searchParams.get('compareFrom'), to: url.searchParams.get('compareTo') };
        return route.fulfill({ json: { status: 'draft', currency: 'SAR', period, comparisonPeriod,
          current: statement(period, ar ? 12000 : 27000, 2000),
          comparison: ar ? statement(comparisonPeriod, 10000, 2000) : null,
          firstPostedDate: '2025-12-19', accountingReview: 'required', oci: 'unassessed',
        } });
      });
      await page.addInitScript(() => {
        const original = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get;
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { get() {
          const win = original.call(this);
          if (win && this.dataset.printDocument) win.print = () => { window.printHTML = this.contentDocument.documentElement.outerHTML; };
          return win;
        } });
      });
      await page.goto(`http://127.0.0.1:${server.address().port}/?lang=${lang}&agency=${agency}`);
      const name = ar ? 'وكالة A' : 'Agency B';
      const download = page.getByRole('button', { name: ar ? 'تصدير CSV' : 'Export CSV', exact: true });
      const print = page.getByRole('button', { name: ar ? 'طباعة المسودة' : 'Print draft', exact: true });
      await download.waitFor();
      await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(button => ['تصدير CSV', 'Export CSV'].includes(button.textContent)).disabled);
      assert.ok(await page.getByText(name, { exact: true }).isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const pending = page.waitForEvent('download');
      await download.click();
      const file = await pending;
      const filename = path.join(out, `draft-${lang}-${width}.csv`);
      await file.saveAs(filename);
      const csv = fs.readFileSync(filename, 'utf8');
      assert.ok(csv.includes(name));
      assert.ok(!csv.includes(ar ? 'Agency B' : 'وكالة A'));
      assert.ok(csv.includes(ar ? '"140","120"' : '"290",""'));
      if (width === 1536) {
        await print.click();
        await page.waitForFunction(() => !!window.printHTML);
        const html = await page.evaluate(() => window.printHTML);
        assert.ok(html.includes(name) && html.includes(ar ? 'مسودة حزمة القوائم المالية' : 'Draft financial statements'));
        assert.ok(!/<(input|button|form)\b/.test(html));
        const paper = await browser.newPage();
        await paper.setContent(html);
        for (const format of ['A4', 'Letter']) await paper.pdf({ path: path.join(out, `draft-${lang}-${format}.pdf`), format });
        await paper.close();
      }
      await page.getByLabel(ar ? 'بداية الفترة' : 'Period start', { exact: true }).fill('2026-03-01');
      assert.ok(await download.isDisabled() && await print.isDisabled());
      assert.deepEqual(errors, []);
      results.push({ lang, width, agency, pdf: width === 1536, csv: true, staleScopeDisabled: true, PASS: true });
      await page.close();
    }
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(JSON.stringify({ passed: results.length }));
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
