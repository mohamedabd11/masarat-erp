// @vitest-environment happy-dom
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CreateInvoiceButton } from '@/components/bookings/CreateInvoiceButton';
import { InvoicesClient } from '@/components/invoices/InvoicesClient';
import { ChequesClient } from '@/components/cheques/ChequesClient';
import { ReceiptVouchersClient } from '@/components/payments/ReceiptVouchersClient';
import { EmployeesClient } from '@/components/employees/EmployeesClient';
import { todayIsoDate } from '@/lib/report-dates';
import { downloadCSV } from '@/lib/csv-download';
import { PaymentsClient } from '@/components/payments/PaymentsClient';

const bookingFixture = vi.hoisted(() => ({ rows: [] as any[], refresh: vi.fn(), canBook:true }));
vi.mock('@/hooks/useFirestoreBookings', () => ({ useFirestoreBookings: () => ({bookings:bookingFixture.rows,loading:false,error:null,refresh:bookingFixture.refresh}) }));
vi.mock('@/providers/SubscriptionProvider', () => ({ useSubscription: () => ({isLoading:false,canAccess:(feature:string)=>feature==='bookings'?bookingFixture.canBook:feature!=='receipt_vouchers'}) }));

vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (key: string) => key }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: any) => createElement('a', props, children) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'test' } }) }));
vi.mock('@masarat/firebase', () => ({ getApp: () => ({}), useAuth: () => ({ user: { uid: 'owner', agencyId: 'test', claims: { role: 'owner' } }, loading: false }) }));
vi.mock('@/lib/csv-download', () => ({ downloadCSV: vi.fn() }));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  bookingFixture.rows = [];
  bookingFixture.canBook = true;
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren();
});
const buttons = () => [...container.querySelectorAll('button')];
async function click(text: string) {
  const button = buttons().find(b => b.textContent?.trim() === text);
  expect(button, text).toBeTruthy();
  await act(async () => { button!.click(); await new Promise(resolve => setTimeout(resolve,10)); });
}
async function input(node: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function prepared(options?: RequestInit) {
  return new Headers(options?.headers).get('X-Masarat-Delivery') === 'prepare';
}
const prepare = () => Response.json({ generation: 'a'.repeat(64), requiresReview: false });

it('requires confirmation then refreshes the real invoice list without focus or reload', async () => {
  let documents: any[] = [];
  let posts = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/settings?view=vat') return Response.json({ agency: { isVatRegistered: false } });
    if (path === '/api/invoices') return Response.json({ invoices: documents });
    expect(path).toBe('/api/invoices/create');
    if (prepared(options)) return prepare();
    posts++;
    documents = [{ id: 'new', invoiceNumber: 'INV-NEW', type: '380', status: 'issued', totalHalalas: 10300, paidHalalas: 0, issueDate: todayIsoDate(), buyerNameAr: 'Customer' }];
    return Response.json({ success: true, invoiceId: 'new', invoiceNumber: 'INV-NEW' });
  }));
  await act(async () => root.render(createElement('div', null,
    createElement(InvoicesClient, { locale: 'en' }),
    createElement(CreateInvoiceButton, { bookingId: 'booking', agencyId: 'test', bookingStatus: 'confirmed', grandTotalHalalas: 10300 }),
  )));
  await vi.waitFor(() => expect(container.textContent).toContain('Issue Commercial Invoice'));
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await click('Issue Commercial Invoice');
  expect(posts).toBe(0);
  await click('Issue Commercial Invoice');
  await vi.waitFor(() => expect(container.querySelector('a[href="/en/invoices/new"]')).toBeTruthy());
  expect(posts).toBe(1);
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('103'));
});

it.each([false, true])('cheque form reports failure or refreshes the saved document (success=%s)', async success => {
  let documents: any[] = [];
  let posts = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/banking/accounts') return Response.json({ accounts: [{ id: 'bank', type: 'bank', nameAr: 'Bank', currency: 'SAR', isActive: true }] });
    if (path.startsWith('/api/cheques?targets=')) return Response.json({ targets: [{ id: 'invoice', customerId: 'customer', number: 'INV-2026-000025', name: 'Customer', amount: 23000 }] });
    expect(path).toBe('/api/cheques');
    if (options?.method !== 'POST') return Response.json({ cheques: documents });
    if (prepared(options)) return prepare();
    posts++;
    const body = JSON.parse(String(options.body));
    expect(body).toMatchObject({ invoiceId: 'invoice', amountHalalas: 23000, bankAccountId: 'bank', issueDate: todayIsoDate() });
    if (!success) return Response.json({ error: 'Bank rejected this request' }, { status: 422 });
    documents = [{ id: 'saved', type: 'incoming', chequeNumber: body.chequeNumber, amountHalalas: 23000, status: 'pending', payerName: 'Customer', issueDate: body.issueDate }];
    return Response.json({ success: true, id: 'saved' });
  }));
  await act(async () => root.render(createElement(ChequesClient, { locale: 'en' })));
  await vi.waitFor(() => expect(buttons().some(b => b.textContent?.includes('New Cheque'))).toBe(true));
  await click('New Cheque');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  const select = container.querySelector<HTMLSelectElement>('#cheque-target')!;
  await act(async () => { select.value = 'invoice'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  const form = select.form!;
  await input(form.querySelector('input[type="text"]')!, 'UAT22-C1');
  await input(form.querySelector('#issuing-bank')!, 'Bank');
  await input(form.querySelector('input[type="number"]')!, '230');
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  await vi.waitFor(() => {
    if (success) expect(container.querySelector('form')).toBeNull();
    else expect(form.querySelector('[role="alert"]')?.textContent).toContain('Bank rejected');
  });
  expect(posts).toBe(1);
  if (success) expect(container.textContent).toContain('UAT22-C1');
});

it('does not offer another reversal for an already reversed receipt on either layout', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    vouchers: [{ id: 'receipt', kind: 'receipt', voucherNumber: 'RV1', customerName: 'Customer', amountHalalas: 1000, isRefund: false, reversed: true, method: 'cash' }],
    summary: { collected: 1000, refunded: 1000, standalone: 1 }, pagination: { total: 1, totalPages: 1 },
  })));
  await act(async () => root.render(createElement(ReceiptVouchersClient, { locale: 'en' })));
  await vi.waitFor(() => expect(container.textContent).toContain('RV1'));
  expect(buttons().filter(b => b.textContent?.trim() === 'Reverse')).toHaveLength(0);
});

it('exports zero due for the credited 265.01 invoice using the same amount as its screen', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ invoices: [{
    id: 'credited', invoiceNumber: 'INV-2026-000024', type: '388', status: 'credit_noted', totalHalalas: 26501,
    paidHalalas: 0, creditedHalalas: 26501, buyerNameAr: 'Customer', issueDate: todayIsoDate(),
  }] })));
  await act(async () => root.render(createElement(InvoicesClient, { locale: 'en' })));
  await vi.waitFor(() => expect(container.textContent).toContain('INV-2026-000024'));
  await click('Export CSV');
  const rows = vi.mocked(downloadCSV).mock.calls.at(-1)![0];
  expect(rows[1]).toEqual(['INV-2026-000024','Customer',todayIsoDate(),'265.01','0.00','0.00','credit_noted']);
});

it.each(['success','failure','mismatch'] as const)('payment-page aging never substitutes unbilled booking prices (%s)', async mode => {
  bookingFixture.rows = [{id:'huge',bookingNumber:'BK-HUGE',serviceType:'package',status:'confirmed',totalPriceHalalas:99999999,paidHalalas:0,customerNameAr:'Unbilled package',createdAt:new Date().toISOString()}];
  vi.stubGlobal('fetch',vi.fn(async(path:string)=>{
    expect(path).toBe('/api/payments?limit=1');
    if(mode==='failure') return Response.json({error:'Unavailable'},{status:503});
    return Response.json({summary:{netCollected:0,outstanding:120684,asOf:todayIsoDate(),
      aging:{current:mode==='mismatch'?99999999:0,days1to30:120684,days31to60:0,days61to90:0,days91plus:0,totalOutstanding:120684}}});
  }));
  await act(async()=>root.render(createElement(PaymentsClient,{locale:'en'})));
  if(mode==='success') {
    await vi.waitFor(()=>expect(container.textContent).toContain('Outstanding invoices only'));
    const heading=[...container.querySelectorAll('h2')].find(h=>h.textContent?.includes('Aging Report'))!;
    const aging=heading.parentElement!.parentElement!;
    expect(aging.textContent).toContain('1,206.84');
    expect(aging.textContent).not.toContain('999,999.99');
    const label=[...container.querySelectorAll('p')].find(p=>p.textContent==='Total Outstanding')!;
    expect(label.parentElement!.textContent).toContain('1,206.84');
  } else {
    await vi.waitFor(()=>expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not load invoice balances'));
    expect([...container.querySelectorAll('p')].some(p=>p.textContent==='Total Outstanding')).toBe(false);
    expect(container.textContent).not.toContain('Aging Report —');
  }
});

it('keeps financial balances available without the operational bookings section', async () => {
  bookingFixture.canBook=false;
  vi.stubGlobal('fetch',vi.fn(async(path:string)=>{
    expect(path).toBe('/api/payments?limit=1');
    return Response.json({summary:{netCollected:1000,outstanding:120684,asOf:todayIsoDate(),
      aging:{current:0,days1to30:120684,days31to60:0,days61to90:0,days91plus:0,totalOutstanding:120684}}});
  }));
  await act(async()=>root.render(createElement(PaymentsClient,{locale:'en'})));
  await vi.waitFor(()=>expect(container.textContent).toContain('1,206.84'));
  expect(container.querySelector('a[href="/en/invoices"]')).toBeTruthy();
  expect(container.querySelector('table')).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('the real bookings hook makes no request when access is disabled and clears previously loaded rows', async () => {
  const {useFirestoreBookings}=await vi.importActual<typeof import('@/hooks/useFirestoreBookings')>('@/hooks/useFirestoreBookings');
  function View({enabled}:{enabled:boolean}) {
    const state=useFirestoreBookings({enabled});
    return createElement('p',null,state.loading?'loading':`${state.bookings.length} bookings`);
  }
  const fetchMock=vi.fn(async()=>Response.json({bookings:[{id:'booking'}]}));
  vi.stubGlobal('fetch',fetchMock);
  await act(async()=>root.render(createElement(View,{enabled:false})));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(container.textContent).toBe('0 bookings');
  await act(async()=>root.render(createElement(View,{enabled:true})));
  await vi.waitFor(()=>expect(container.textContent).toBe('1 bookings'));
  await act(async()=>root.render(createElement(View,{enabled:false})));
  expect(container.textContent).toBe('0 bookings');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('saves an adjusted payslip to the API and reads the same amounts after remount', async () => {
  let payslips: any[] = [];
  const employee = { id: 'emp', nameAr: 'Employee', employeeNumber: 'E1', nationalityType: 'expat', gosiScheme: 'exempt', isActive: true, salaryHalalas: 10000 };
  let posts = 0;
  vi.stubGlobal('fetch', vi.fn(async (path: string, options?: RequestInit) => {
    if (path.startsWith('/api/employees?')) return Response.json({ employees: [employee], pagination: { totalPages: 1 } });
    if (path === '/api/departments') return Response.json({ departments: [] });
    if (path.startsWith('/api/salary-payments?')) return Response.json({ salaryPayments: [], pagination: { totalPages: 1 } });
    if (path.startsWith('/api/employees/advances?')) return Response.json({ due: [] });
    if (path === '/api/employees/contracts') return Response.json({ contracts: [] });
    if (path === '/api/banking/accounts') return Response.json({ accounts: [] });
    if (path.startsWith('/api/employees/payslips?')) return Response.json({ payslips });
    expect(path).toBe('/api/employees/payslips');
    if (prepared(options)) return prepare();
    const body = JSON.parse(String(options?.body)); posts++;
    expect(body).toMatchObject({ employeeId: 'emp', otherAllowancesHalalas: 2000, deductionsHalalas: 500 });
    payslips = [{ ...body, id: 'slip', housingAllowanceHalalas: 0, transportAllowanceHalalas: 0, advanceDeductionHalalas: 0, gosiEmployeeHalalas: 0, netHalalas: 11500 }];
    return Response.json({ success: true, id: 'slip' });
  }));
  const mount = async () => {
    await act(async () => root.render(createElement(EmployeesClient, { locale: 'en' })));
    await click('Salaries');
    await vi.waitFor(() => expect(container.textContent).toContain('Adjust'));
  };
  await mount();
  await click('Adjust');
  const fields = [...container.querySelectorAll<HTMLInputElement>('tbody input')];
  expect(fields).toHaveLength(2);
  await input(fields[0]!, '20'); await input(fields[1]!, '5');
  await click('Approve and save payslip');
  await vi.waitFor(() => expect(container.textContent).not.toContain('Estimated before GOSI'));
  expect(posts).toBe(1);
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(EmployeesClient, { locale: 'en' })));
  await click('Salaries');
  await vi.waitFor(() => expect(container.textContent).toContain('115.00'));
  expect(container.textContent).not.toContain('Estimated before GOSI');
});
