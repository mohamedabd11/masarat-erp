// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SubscriptionProvider } from '@/providers/SubscriptionProvider';
import { AccountWorkspace } from '@/components/layout/AccountWorkspace';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { InvoiceDetailClient as CurrentInvoiceDetailClient } from '@/components/invoices/InvoiceDetailClient';
import { InvoicesClient as CurrentInvoicesClient } from '@/components/invoices/InvoicesClient';
import { UpgradeGate } from '@/components/ui/UpgradeGate';
import { RefundCustomerCreditModal } from '@/components/invoices/RefundCustomerCreditModal';
import { notifyDataChange } from '@/lib/data-refresh';

const fixture = vi.hoisted(() => ({ user: { uid: 'u-a', agencyId: 'a', claims: { role: 'owner' } } }));
vi.mock('@masarat/firebase', () => ({ getApp: () => ({}), useAuth: () => ({ user: fixture.user, loading: false }) }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'synthetic-token' } }) }));
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (key: string) => key }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props}>{children}</a> }));
vi.mock('@/components/invoices/InvoiceSupplier', () => ({ InvoiceSupplier: () => null }));
vi.mock('@/components/bookings/BookingPaymentPlanSection', () => ({ BookingPaymentPlanSection: () => null }));
const baseline = process.env['UAT39_BASELINE_DIR'];
const InvoiceDetailClient = baseline ? (await import(baseline + '/InvoiceDetailClient.tsx')).InvoiceDetailClient : CurrentInvoiceDetailClient;
const InvoicesClient = baseline ? (await import(baseline + '/InvoicesClient.tsx')).InvoicesClient : CurrentInvoicesClient;
let root: Root, host: HTMLDivElement, offline: boolean, documentStatus: number, paid: number, blocked: boolean;
let send: ReturnType<typeof vi.fn<[path: string, options?: RequestInit], Promise<Response>>>;
const invoice = (id = 'one') => ({ id, agencyId: 'a', invoiceNumber: 'INV-SYNTHETIC', issueDate: '2026-12-29',
  type: '388', status: 'partial', subtotalHalalas: 1000, totalHalalas: 1150, vatHalalas: 150,
  paidHalalas: paid, creditedHalalas: 0, buyerNameAr: 'Synthetic', buyerNameEn: 'Synthetic',
  bookingId: 'booking-a', lines: [{ description: 'Line', quantity: 1, unitPriceHalalas: 1000, totalHalalas: 1000, vatHalalas: 150 }] });
function portal(children: React.ReactNode) { return <SubscriptionProvider><AccountWorkspace><SectionAccess feature="invoices">{children}</SectionAccess></AccountWorkspace></SubscriptionProvider>; }
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
const mount = async (children: React.ReactNode) => { await act(async () => root.render(portal(children))); await settle(); await settle(); };
function button(text: string) { return [...host.querySelectorAll('button')].find(node => node.textContent?.trim() === text || node.getAttribute('aria-label') === text)!; }
async function click(text: string) { await act(async () => button(text).click()); await settle(); }
async function fill(selector: string, value: string) {
  await act(async () => {
    const field = host.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
    const proto = field.tagName === 'SELECT' ? HTMLSelectElement.prototype : field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
}
async function outage() {
  offline = true;
  await act(async () => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); window.dispatchEvent(new Event('offline')); notifyDataChange('/api/settings', 'PATCH'); window.dispatchEvent(new Event('focus')); });
  await settle(); await settle();
}
async function reconnect() {
  offline = false;
  await act(async () => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); window.dispatchEvent(new Event('online')); });
  await settle(); await settle(); await settle();
  await click('Resume');
}
beforeEach(() => {
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  fixture.user = { uid: 'u-a', agencyId: 'a', claims: { role: 'owner' } };
  offline = blocked = false; documentStatus = 200; paid = 400;
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
  send = vi.fn(async (path: string, options?: RequestInit) => {
    if (offline) throw new TypeError('Network unavailable');
    if (options?.method && options.method !== 'GET') throw Error('No financial write allowed in this test');
    if (path.includes('settings')) return Response.json(blocked ? { error: 'denied' } : {
      agency: { nameAr: 'Synthetic', subscriptionStatus: 'active', plan: 'active', subscriptionEndDate: '2099-01-01', isVatRegistered: true, vatRate: 15 }, user: { role: 'owner', permissions: null }, overrides: [],
    }, { status: blocked ? 401 : 200 });
    if (/\/api\/invoices\/one(?:\?|$)/.test(path) || path === '/api/invoices/two') return Response.json(documentStatus === 200 ? { invoice: invoice(path.includes('two') ? 'two' : 'one') } : { error: 'rejected' }, { status: documentStatus });
    if (path === '/api/invoices') return Response.json({ invoices: [invoice()], summary: { totalInvoiced: 1150, totalCollected: paid, totalOutstanding: 1150 - paid } });
    if (path.includes('banking/accounts')) return Response.json({ accounts: [1, 2].map(n => ({ id: `cash-${n}`, nameAr: `Cash ${n}`, nameEn: `Cash ${n}`, type: 'cash', currency: 'SAR', isActive: true })) });
    return Response.json({ booking: { bookingNumber: 'BK-SYNTHETIC' }, customers: [], lines: [] });
  });
  vi.stubGlobal('fetch', send);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });

it('keeps the actual invoice payment modal and every field through account failure and document revalidation', async () => {
  await mount(<InvoiceDetailClient locale="en" invoiceId="one" />); await click('Record Payment');
  await fill('[name="amountSAR"]', '1'); await fill('[name="paymentMethod"]', 'cash');
  await fill('select:not([name])', 'cash-2'); await fill('[name="reference"]', 'DO-NOT-POST-39'); await fill('[name="notes"]', 'Keep notes');
  const field = host.querySelector<HTMLInputElement>('[name="reference"]')!;
  await outage(); expect(field.closest('[hidden]')).not.toBeNull();
  await reconnect();
  expect(host.textContent).not.toContain('Invoice not found');
  expect(host.querySelector('[name="reference"]')).toBe(field);
  expect(field.value).toBe('DO-NOT-POST-39'); expect(field.closest('[hidden]')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('[name="amountSAR"]')!.value).toBe('1');
  expect(host.querySelector<HTMLSelectElement>('[name="paymentMethod"]')!.value).toBe('cash');
  expect(host.querySelector<HTMLSelectElement>('select:not([name])')!.value).toBe('cash-2');
  expect(host.querySelector<HTMLInputElement>('[name="notes"]')!.value).toBe('Keep notes');
  expect(send.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});
it('preserves the actual new invoice modal during a focus-triggered list failure, retry and explicit resume', async () => {
  await mount(<InvoicesClient locale="en" />); await click('New Invoice');
  await fill('[aria-label="Description for line 1"]', 'Line stays');
  const fields = [
    ['[aria-label="Customer name"]', 'Synthetic buyer'], ['[aria-label="Mobile"]', '0501234567'],
    ['[aria-label="Due date"]', '2027-01-15'], ['[aria-label="Quantity for line 1"]', '2'],
    ['[aria-label="Unit price for line 1"]', '12.50'], ['[aria-label="Unit Discount (SAR)"]', '0.50'],
    ['[aria-label="Invoice notes"]', 'Keep invoice notes'],
  ];
  for (const [selector, value] of fields) await fill(selector!, value!);
  const field = host.querySelector<HTMLInputElement>('[aria-label="Description for line 1"]')!;
  await outage(); await reconnect();
  expect(host.querySelector('[aria-label="Description for line 1"]')).toBe(field); expect(field.value).toBe('Line stays');
  for (const [selector, value] of fields) expect(host.querySelector<HTMLInputElement>(selector!)!.value).toBe(value);
  await click('Close new invoice'); await click('New Invoice');
  expect(host.querySelector<HTMLInputElement>('[aria-label="Description for line 1"]')!.value).toBe('');
});
it.each([401, 403, 404])('drops the actual document draft on confirmed document rejection %i and recovers from true not-found only after a new read', async status => {
  await mount(<InvoiceDetailClient locale="en" invoiceId="one" />); await click('Record Payment');
  await fill('[name="reference"]', 'Discard me'); documentStatus = status;
  await act(async () => window.dispatchEvent(new Event('focus'))); await settle();
  expect(host.querySelector('[name="reference"]')).toBeNull();
  if (status === 404) expect(host.textContent).toContain('Invoice not found');
  else expect(host.textContent).not.toContain('Invoice not found');
  documentStatus = 200; await click('Retry'); expect(host.querySelector('[name="reference"]')).toBeNull(); await click('Record Payment');
  expect(host.querySelector<HTMLInputElement>('[name="reference"]')!.value).toBe('');
});
it('retains a payment draft on a 503 document read and uses refreshed outstanding validation before any POST', async () => {
  await mount(<InvoiceDetailClient locale="en" invoiceId="one" />); await click('Record Payment');
  await fill('[name="amountSAR"]', '1'); await fill('[name="paymentMethod"]', 'cash'); await fill('select:not([name])', 'cash-2');
  const field = host.querySelector<HTMLInputElement>('[name="amountSAR"]')!;
  documentStatus = 503; await act(async () => window.dispatchEvent(new Event('focus'))); await settle();
  expect(field.closest('[hidden]')).not.toBeNull(); expect(host.textContent).not.toContain('Invoice not found');
  documentStatus = 200; paid = 1100; await click('Retry');
  expect(host.querySelector('[name="amountSAR"]')).toBe(field);
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))); await settle();
  expect(send.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
});
it('does not restore a prior document or account draft when its scope changes', async () => {
  await mount(<InvoiceDetailClient locale="en" invoiceId="one" />); await click('Record Payment'); await fill('[name="reference"]', 'Private one');
  await mount(<InvoiceDetailClient locale="en" invoiceId="two" />);
  expect(host.querySelector('[name="reference"]')).toBeNull();
  await click('Record Payment'); expect(host.querySelector<HTMLInputElement>('[name="reference"]')!.value).toBe('');
  fixture.user = { uid: 'u-b', agencyId: 'b', claims: { role: 'accountant' } }; await mount(<InvoiceDetailClient locale="en" invoiceId="two" />);
  expect(host.querySelector('[name="reference"]')).toBeNull();
});
it('clears an explicitly cancelled payment form when reopening it', async () => {
  await mount(<InvoiceDetailClient locale="en" invoiceId="one" />); await click('Record Payment'); await fill('[name="reference"]', 'Cancelled');
  await click('Close payment'); await click('Record Payment');
  expect(host.querySelector<HTMLInputElement>('[name="reference"]')!.value).toBe('');
});
it('ignores a slow response belonging to a document left behind during revalidation', async () => {
  const original = send.getMockImplementation()!;
  let release!: (response: Response) => void;
  let slow = false;
  send.mockImplementation((path: string, options?: RequestInit) => path === '/api/invoices/one' && slow
    ? new Promise<Response>(resolve => { release = resolve; }) : original(path, options));
  await mount(<InvoiceDetailClient locale="en" invoiceId="one" />); await click('Record Payment'); await fill('[name="reference"]', 'Private old document');
  slow = true; await act(async () => window.dispatchEvent(new Event('focus'))); await settle();
  await mount(<InvoiceDetailClient locale="en" invoiceId="two" />);
  await act(async () => release(Response.json({ invoice: invoice('one') }))); await settle();
  expect(host.querySelector('[name="reference"]')).toBeNull(); await click('Record Payment');
  expect(host.querySelector<HTMLInputElement>('[name="reference"]')!.value).toBe('');
});
it('keeps a real refund field inside UpgradeGate hidden during transport failure, but destroys it when the session is denied', async () => {
  await mount(<UpgradeGate feature="invoices"><RefundCustomerCreditModal locale="en" invoiceId="one" creditHalalas={500} onClose={() => {}} onRefund={() => {}} /></UpgradeGate>);
  const field = host.querySelector<HTMLInputElement>('input[type="number"]')!; await fill('input[type="number"]', '2');
  await outage(); await reconnect(); expect(host.querySelector('input[type="number"]')).toBe(field); expect(field.value).toBe('2');
  blocked = true; await act(async () => notifyDataChange('/api/settings', 'PATCH')); await settle();
  expect(host.querySelector('input[type="number"]')).toBeNull();
});
