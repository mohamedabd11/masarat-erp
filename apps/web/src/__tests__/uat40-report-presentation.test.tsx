// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Reports from '@/app/[locale]/(dashboard)/reports/page';
import { SubscriptionProvider } from '@/providers/SubscriptionProvider';
import { useReportOutput } from '@/hooks/useReportOutput';
import { reportRangeIssue, validateReportRange } from '@/lib/report-dates';
import { REPORT_CATALOG, reportFileName, reportTitle } from '@/lib/report-catalog';

const fixture = vi.hoisted(() => ({ locale: 'en', user: { uid: 'synthetic-owner', agencyId: 'fixture', claims: { role: 'owner' } },
  auth: { currentUser: { uid: 'synthetic-owner', getIdToken: async () => 'synthetic-local' } } }));
vi.mock('@masarat/firebase', () => ({ useAuth: () => ({ user: fixture.user, loading: false }), getApp: () => ({}) }));
vi.mock('firebase/auth', () => ({ getAuth: () => fixture.auth }));
vi.mock('next-intl', () => ({ useLocale: () => fixture.locale }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a> }));
vi.mock('recharts', () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return Object.fromEntries(['ResponsiveContainer', 'BarChart', 'Bar', 'CartesianGrid', 'XAxis', 'YAxis', 'Tooltip', 'Legend', 'PieChart', 'Pie', 'Cell', 'LineChart', 'Line', 'AreaChart', 'Area'].map(key => [key, Box]));
});
const pdf=vi.hoisted(()=>({fonts:vi.fn(),create:vi.fn(),download:vi.fn()}));
vi.mock('@/lib/trial-balance-pdf',()=>({loadTrialPdfFonts:(...args:unknown[])=>pdf.fonts(...args),createTrialBalancePdf:(...args:unknown[])=>pdf.create(...args),downloadPdf:(...args:unknown[])=>pdf.download(...args)}));
let host: HTMLDivElement, root: Root, accessStatus: number,vatNotRegistered:boolean;
let send: ReturnType<typeof vi.fn<[path: string, options?: RequestInit], Promise<Response>>>;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
async function mount(node: React.ReactNode = <Reports />) {
  await act(async () => root.render(<SubscriptionProvider>{node}</SubscriptionProvider>)); await settle(); await settle();
}
function button(name: string) { return [...host.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === name)!; }
async function click(name: string) { await act(async () => { const b = button(name); if (b.type === 'submit' && b.closest('form')) b.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); else b.click(); }); await settle(); }
async function selectTab(id: string) { await act(async () => { const picker=host.querySelector<HTMLSelectElement>('select[aria-controls=report-panel]')!; picker.value=id; picker.dispatchEvent(new Event('change',{bubbles:true})); }); await settle(); }
async function date(index: number, value: string) {
  await act(async () => {
    const input = host.querySelectorAll<HTMLInputElement>('#report-panel input[type=date]')[index]!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }); await settle();
}
function dates() { return [...host.querySelectorAll<HTMLInputElement>('#report-panel input[type=date]')].map(input => input.value); }
beforeEach(() => {
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('alert', vi.fn()); vi.spyOn(window, 'print').mockImplementation(() => {});
  fixture.locale = 'en'; fixture.user={uid:'synthetic-owner',agencyId:'fixture',claims:{role:'owner'}};fixture.auth.currentUser={uid:'synthetic-owner',getIdToken:async()=> 'synthetic-local'};accessStatus = 200;vatNotRegistered=false;pdf.fonts.mockReset().mockResolvedValue({});pdf.create.mockReset().mockReturnValue(new Blob(['synthetic']));pdf.download.mockReset(); window.history.replaceState(null, '', '/');
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  send = vi.fn(async (path: string, options?: RequestInit) => {
    if (options?.method && options.method !== 'GET') throw Error('No financial writes');
    const u = new URL(path, 'http://fixture'), p = u.pathname, period = { from: u.searchParams.get('from'), to: u.searchParams.get('to') };
    if (p === '/api/settings') return Response.json({ agency: { plan: 'active', subscriptionStatus: 'active', subscriptionEndDate: '2099-01-01', isVatRegistered: true, vatRate: 15 }, user: { role: 'owner', permissions: null }, overrides: [] });
    if (p.endsWith('/access')) return Response.json(accessStatus === 200 ? { uid: fixture.user.uid, agencyId: fixture.user.agencyId, role: 'owner' } : { error: 'denied' }, { status: accessStatus });
    if (p === '/api/accounting/coa') return Response.json({ accounts: [] });
    if (p === '/api/reports/dashboard') return Response.json({ monthly: [{ month: 1, bookings: 0, documents: 1, rev: 10000, vat: 1500, grandTotal: 11500, revenue: 10000, expenses: 0, netIncome: 10000, hasLedgerActivity: true }], typeMix: [], period: { from: '2026-01-01', to: '2026-12-29' } });
    if (p === '/api/reports/equity-movement') return Response.json({ period, comparisonPeriod: { from: '2025-01-01', to: '2025-12-29' }, currency: 'SAR', current: { rows: [{ code: '3100', nameEn: 'Capital', nameAr: 'رأس المال', opening: 0, movement: 3150, closing: 3150 }], totals: { opening: 0, movement: 3150, closing: 3150 }, reconciled: true, difference: 0 }, comparison: { rows: [], totals: { opening: 0, movement: 0, closing: 0 }, reconciled: true, difference: 0 } });
    if (p === '/api/reports/pl') return Response.json({ period, revenue: [{ code: '4100', nameEn: 'Revenue', nameAr: 'إيراد', balance: 141050 }], expenses: [{ code: '5000', nameEn: 'Expense', nameAr: 'مصروف', balance: 287900 }], totalRevenue: 141050, totalExpenses: 287900, netIncome: -146850 });
    if (p === '/api/reports/cash-flow') return Response.json({ period, operating: { netIncome: -146850, adjustments: [], total: 3150 }, investing: { lines: [], total: 0 }, financing: { lines: [], total: 0 }, netCashChange: 3150, exchangeRateEffect: 0, cashAndBankChange: 3150, difference: 0, isReconciled: true, unclassified: [] });
    if (p === '/api/accounting/trial-balance') return Response.json({ asOf: u.searchParams.get('asOf'), from: period.from, rows: [], accounts: [], grandTotalDebit: 951846, grandTotalCredit: 951846, grandPeriodDebit: 951846, grandPeriodCredit: 951846, isBalanced: true });
    if (p === '/api/reports/vat-return'&&vatNotRegistered) return Response.json({error:'الوكالة غير مسجلة في ضريبة القيمة المضافة',code:'VAT_NOT_REGISTERED',vatRegistered:false},{status:422});
    if(p==='/api/reports/supplier-profitability')return Response.json({...period,rows:[{supplierId:'fixture',supplierName:'SYNTHETIC-SUPPLIER',paymentCount:1,bookingCount:1,totalRevenue:10000,totalCost:7500,totalProfit:2500,marginPct:25}],totals:{totalRevenue:10000,totalCost:7500,totalProfit:2500,marginPct:25}});
    if (p === '/api/reports/vat-return') return Response.json({ period, sales: { count: 1, netAmount: 10000, vatAmount: 1500, grossAmount: 11500 }, creditNotes: { count: 0, netAmount: 0, vatAmount: 0 }, purchases: { count: 0, netAmount: 0, vatAmount: 0, linkedInputVat: 0, inputVatDifference: 0, unmatchedCount: 0 }, summary: { standardRatedSales: 10000, zeroRatedSales: 0, exemptSales: 0, outOfScopeSales: 0, unclassifiedSales: 0, unclassifiedCount: 0, outputVat: 1500, inputVat: 300, netVatPayable: 1200 }, reconciliation: { outputVatFromInvoices: 1500, outputVatFromGl: 1500, difference: 0, reconciled: true } });
    throw Error('Unexpected request: ' + p);
  }); vi.stubGlobal('fetch', send);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([
  ['', '2026-12-29', false, 'required'], ['2026-12-30', '2026-12-29', false, 'order'],
  ['2026-02-29', '2026-03-01', false, 'date'], ['2028-02-29', '2028-02-29', false, null],
  ['2026-12-31', '2027-01-01', false, null], ['2027-01-01', '2026-12-31', false, 'order'],
  ['', '2026-12-29', true, null], ['', '', true, 'required'],
] as const)('classifies %s–%s (optional=%s) without changing API validation', (from, to, optional, expected) => {
  expect(reportRangeIssue(from, to, optional)).toBe(expected);
  if (!optional) expect(validateReportRange(from, to).valid).toBe(expected === null);
});

for (const lang of ['ar', 'en']) for (const tab of ['equity', 'pl', 'cashflow', 'trial', 'vat']) {
  it(`${lang}/${tab}: invalid range hides old results and all output; correction accepts same-day and year boundary`, async () => {
    fixture.locale = lang; const ar = lang === 'ar'; await mount(); await selectTab(tab);
    const endpoint = tab === 'trial' ? '/api/accounting/trial-balance' : '/api/reports/' + ({ equity: 'equity-movement', pl: 'pl', cashflow: 'cash-flow', vat: 'vat-return' } as Record<string, string>)[tab];
    expect(send.mock.calls.some(([p]) => p.startsWith(endpoint + '?'))).toBe(true);
    const fromIndex = tab === 'trial' ? 1 : 0, toIndex = tab === 'trial' ? 0 : 1;
    const resultSelector = tab === 'pl' ? '#report-panel p.tabular-nums' : ['cashflow', 'vat'].includes(tab) ? '#report-panel .tabular-nums' : '#report-panel table';
    await date(toIndex, '2026-12-29'); await date(fromIndex, '2026-12-30');
    const reads = send.mock.calls.length;
    expect(host.querySelector('[role=alert]')?.textContent).toContain(ar ? 'تاريخ البداية قبل تاريخ النهاية أو مساويًا له' : 'start date must be on or before the end date');
    expect(host.querySelector(resultSelector)).toBeNull();
    expect(host.textContent).not.toContain(ar ? 'حدّث لعرض الفترة المختارة' : 'Refresh to view the selected period');
    for (const b of host.querySelectorAll<HTMLButtonElement>('button')) if (/^(Print|طباعة|Export|تصدير)/.test(b.textContent?.trim() ?? '')) expect(b.disabled).toBe(true);
    await settle(); expect(send.mock.calls.length).toBe(reads);
    await date(fromIndex, '2026-12-29');
    expect(host.querySelector('[role=alert]')).toBeNull();
    if (['equity', 'cashflow', 'pl'].includes(tab)) await click(tab === 'pl' ? (ar ? 'تطبيق الفترة' : 'Apply dates') : (ar ? 'تحديث' : 'Refresh'));
    await settle(); expect(host.querySelector(resultSelector)).not.toBeNull();
    expect([...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => /^(Print|طباعة|Export|تصدير)/.test(b.textContent?.trim() ?? '')).every(b => !b.disabled)).toBe(true);
    expect(dates()[fromIndex]).toBe('2026-12-29');
    await date(toIndex, '2027-01-01'); await date(fromIndex, '2026-12-31');
    if (['equity', 'cashflow', 'pl'].includes(tab)) {
      expect(host.querySelector(resultSelector)).toBeNull();
      await click(tab === 'pl' ? (ar ? 'تطبيق الفترة' : 'Apply dates') : (ar ? 'تحديث' : 'Refresh'));
    }
    await settle(); expect(host.querySelector(resultSelector)).not.toBeNull();
    expect(send.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
  });
}

it.each(['ar', 'en'])('uses canonical %s report names, supporting equity and draft VAT without the authority badge', async lang => {
  fixture.locale = lang; await mount();
  for (const id of Object.keys(REPORT_CATALOG) as (keyof typeof REPORT_CATALOG)[]) {
    expect(host.querySelector(`select[aria-controls=report-panel] option[value="${id}"]`)?.textContent).toBe(reportTitle(id, lang === 'ar'));
    expect(reportFileName(id, lang === 'ar', '2026-12-29')).toContain('2026-12-29.csv');
  }
  await selectTab('equity'); expect(host.querySelector('#report-panel')?.textContent).toContain(lang === 'ar' ? 'تقرير مساند' : 'Supporting report');
  expect(host.textContent).not.toContain('Statement of Changes');
  await selectTab('vat'); expect(host.querySelector('h2')?.textContent).toBe(reportTitle('vat', lang === 'ar'));
  expect(host.textContent).toContain(lang === 'ar' ? 'مسودة — للمراجعة' : 'Draft — review');
  expect(host.querySelector('nav')!.textContent).not.toContain('ZATCA');
});

it('cancels prepared output when dates change, blocks disabled output and still verifies fresh authorization', async () => {
  let finish!: () => void; const commit = vi.fn(); let run!: ReturnType<typeof useReportOutput>['run'];
  function Probe({ view, enabled }: { view: string; enabled: boolean }) { run = useReportOutput('standard', false, view, enabled).run; return null; }
  await mount(<Probe view="old" enabled />);
  const pending = run(async () => { await new Promise<void>(resolve => { finish = resolve; }); return commit; });
  await mount(<Probe view="invalid" enabled={false} />); finish(); await pending; expect(commit).not.toHaveBeenCalled();
  await run(async () => commit); expect(commit).not.toHaveBeenCalled();
  await mount(<Probe view="new" enabled />); await run(async () => commit); expect(commit).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.filter(([p]) => p.startsWith('/api/reports/access')).length).toBe(1);
  accessStatus = 403; await act(async () => { await run(async () => commit); }); expect(commit).toHaveBeenCalledTimes(1);
});

it.each(['range-change', 'unmount'])('ignores a late authorization response after %s', async reason => {
  let run!: ReturnType<typeof useReportOutput>['run']; const commit = vi.fn();
  function Probe({ view }: { view: string }) { run = useReportOutput('standard', false, view).run; return null; }
  await mount(<Probe view="old" />);
  let finish!: (response: Response) => void;
  send.mockImplementationOnce(async () => new Promise<Response>(resolve => { finish = resolve; }));
  const pending = run(async () => commit); await settle();
  if (reason === 'unmount') await mount(null); else await mount(<Probe view="new" />);
  finish(Response.json({ uid: fixture.user.uid, agencyId: fixture.user.agencyId, role: 'owner' }));
  await pending; expect(commit).not.toHaveBeenCalled(); expect(alert).not.toHaveBeenCalled();
});

it.each(['ar', 'en'])('distinguishes net output VAT from net VAT payable in %s without changing the figures', async lang => {
  fixture.locale = lang; await mount();
  const outputLabel = lang === 'ar' ? 'صافي ضريبة المخرجات' : 'Net Output VAT';
  expect(host.textContent).toContain(outputLabel);
  expect(host.textContent).toContain(lang === 'ar' ? 'قبل خصم ضريبة المدخلات' : 'before input VAT');
  expect(host.textContent).not.toContain('صافي ضريبة الفواتير');
  await selectTab('vat');
  expect(host.textContent).toContain(lang === 'ar' ? 'صافي ضريبة القيمة المضافة المستحقة' : 'Net VAT Payable');
  expect(host.textContent).toContain('12.00');
});

// Changing URL-bound display depth cancels output even without a view remount.
it.each(['prepare', 'authorization'])('cancels a late export after a report query changes during %s', async phase => {
  let run!: ReturnType<typeof useReportOutput>['run']; const commit = vi.fn();
  function Probe() { run = useReportOutput('standard', false, 'same-view').run; return null; }
  window.history.replaceState(null, '', '/en/reports?report=trial&trialDepth=3');
  await mount(<Probe />); let finish!: () => void;
  if (phase === 'authorization') send.mockImplementationOnce(async () => { await new Promise<void>(resolve => { finish = resolve; }); return Response.json({ uid: fixture.user.uid, agencyId: fixture.user.agencyId, role: 'owner' }); });
  const pending = run(async () => { if (phase === 'prepare') await new Promise<void>(resolve => { finish = resolve; }); return commit; });
  await settle(); window.history.replaceState(null, '', '/en/reports?report=trial&trialDepth=all'); finish(); await pending;
  expect(commit).not.toHaveBeenCalled(); expect(alert).not.toHaveBeenCalled();
});

for (const locale of ['ar','en']) for (const scenario of ['explained','difference','historical']) {
  it(`${locale}/${scenario}: AP summary keeps discrepancies visible and the signed bridge in accessible details`,async()=>{
    fixture.locale=locale;const original=send.getMockImplementation()!;
    send.mockImplementation(async(path,options)=>path.startsWith('/api/reports/supplier-aging')?Response.json({rows:[],totals:{current:8000,days31_60:0,days61_90:0,days91plus:0,unallocated:0,total:8000},reconciliation:{grossPayablesHalalas:8000,recoverableHalalas:23033,supplierBalanceTotal:-15033,unlinkedVoucherNetHalalas:-10333,unassignedInvoiceCostHalalas:88818,apGlBalance:63452,difference:78485,unexplainedDifference:scenario==='historical'?null:scenario==='difference'?123:0,historicalSnapshotAvailable:scenario!=='historical',balanceSnapshotDate:'2026-12-30',unassignedCostDocuments:[{invoiceId:'private-fixture',number:'INV-SYNTHETIC',amountHalalas:88818}]}}):original(path,options));
    await mount();await selectTab('ap');await settle();expect(button(locale==='ar'?'تصدير':'Export')).toBeUndefined();
    const summary=host.querySelector('#report-panel section>p')!;expect(summary.closest('details')).toBeNull();expect(summary.textContent).toContain('634.52');
    expect(summary.getAttribute('role')).toBe(scenario==='explained'?'status':'alert');
    const details=host.querySelector<HTMLDetailsElement>('#report-panel details[data-print-appendix]')!;expect(details.open).toBe(false);expect(details.querySelector('summary')).not.toBeNull();
    if(scenario!=='historical')for(const amount of ['230.33','150.33','103.33','888.18','INV-SYNTHETIC'])expect(details.textContent).toContain(amount);
    else expect(summary.textContent).toContain(locale==='ar'?'المطابقة التاريخية غير متاحة':'Historical reconciliation unavailable');
    if(scenario==='difference')expect(summary.textContent).toContain('1.23');
    expect(send.mock.calls.every(([,options])=>!options?.method||options.method==='GET')).toBe(true);
  });
}

it.each(['ar','en'])('uses the count-aware document caption in the actual %s overview',async lang=>{
 fixture.locale=lang;await mount();expect(host.textContent).toContain(lang==='ar'?'مستند واحد بعد الإشعارات':'1 document after notes');
});

it.each(['ar','en'])('localizes VAT non-registration and blocks every output (%s)',async lang=>{
 fixture.locale=lang;vatNotRegistered=true;await mount();await selectTab('vat');expect(host.textContent).toContain(lang==='ar'?'الوكالة غير مسجلة في ضريبة القيمة المضافة':'This agency is not registered for VAT.');
 for(const b of host.querySelectorAll<HTMLButtonElement>('button'))if(/^(Print|طباعة|Export|تصدير)/.test(b.textContent?.trim()||''))expect(b.disabled).toBe(true);
 expect(host.querySelector('[data-financial-report-header]')).toBeNull();
});
it.each(['ar','en'])('ties supplier dates and positive denominator to the selected query and invalidates output (%s)',async lang=>{
 fixture.locale=lang;window.history.replaceState(null,'','/?report=supplier-profit&supplierFrom=2026-12-01&supplierTo=2026-12-31');await mount();expect(host.textContent).toContain('25%');
 const calls=()=>send.mock.calls.filter(([p])=>p.startsWith('/api/reports/supplier-profitability'));
 expect(calls().at(-1)?.[0]).toContain('from=2026-12-01&to=2026-12-31');
 await date(0,'2027-01-01');expect(host.querySelector('[role=alert]')).not.toBeNull();expect(host.querySelector('[data-financial-report-header]')).toBeNull();const count=calls().length;
 await settle();expect(calls().length).toBe(count);for(const b of host.querySelectorAll<HTMLButtonElement>('button'))if(/^(Print|طباعة|Export|تصدير)/.test(b.textContent?.trim()||''))expect(b.disabled).toBe(true);
 await date(0,'2026-12-31');expect(calls().at(-1)?.[0]).toContain('from=2026-12-31&to=2026-12-31');expect(host.querySelector('[data-financial-report-header]')).not.toBeNull();expect(host.textContent).toContain('25%');
});

it.each(['ar','en'])('saves a PDF only after fresh authorization and from the selected account range (%s)',async lang=>{
 fixture.locale=lang;window.history.replaceState(null,'','/?report=trial&trialFrom=2026-12-31&trialTo=2026-12-31');await mount();
 await click(lang==='ar'?'حفظ PDF':'Save PDF');await settle();expect(pdf.download).toHaveBeenCalledTimes(1);expect(pdf.create.mock.calls[0][0]).toMatchObject({isAr:lang==='ar',totals:[0,0,0,0,0,0,0,0]});expect(pdf.download.mock.calls[0][1]).toContain('2026-12-31-2026-12-31.pdf');expect(send.mock.calls.some(([p])=>p.includes('/api/reports/access?scope=trial'))).toBe(true);
 await date(1,'2027-01-01');expect(button(lang==='ar'?'حفظ PDF':'Save PDF').disabled).toBe(true);
});
for(const lang of ['ar','en'])for(const change of ['range','depth','identity','denial'])it(`blocks pending ${lang} PDF after ${change}`,async()=>{
 fixture.locale=lang;window.history.replaceState(null,'','/?report=trial');await mount();let done!:(v:unknown)=>void;pdf.fonts.mockReturnValue(new Promise(r=>{done=r}));await click(lang==='ar'?'حفظ PDF':'Save PDF');expect(pdf.fonts).toHaveBeenCalledTimes(1);
 if(change==='range'){const field=host.querySelectorAll<HTMLInputElement>('input[type=date]')[1]!;const next=new Date(field.value+'T12:00:00Z');next.setUTCDate(next.getUTCDate()+1);await date(1,next.toISOString().slice(0,10));}
 if(change==='depth')await act(async()=>{const select=host.querySelector<HTMLSelectElement>('#report-panel select')!;select.value='all';select.dispatchEvent(new Event('change',{bubbles:true}));});
 if(change==='identity'){fixture.user={uid:'other',agencyId:'other',claims:{role:'owner'}};fixture.auth.currentUser={uid:'other',getIdToken:async()=> 'synthetic-other'};await mount();}
 if(change==='denial')accessStatus=403;
 await act(async()=>done({}));await settle();expect(pdf.download).not.toHaveBeenCalled();
});
it.each(['ar','en'])('reports PDF preparation failure without revealing a server detail (%s)',async lang=>{fixture.locale=lang;window.history.replaceState(null,'','/?report=trial');await mount();pdf.fonts.mockRejectedValue(Error('PRIVATE-FONT-STACK'));await click(lang==='ar'?'حفظ PDF':'Save PDF');expect(pdf.download).not.toHaveBeenCalled();expect(host.textContent).not.toContain('PRIVATE-FONT-STACK');expect(host.querySelector('[role=alert]')?.textContent).toContain(lang==='ar'?'تعذّر حفظ PDF':'Unable to save PDF');});
