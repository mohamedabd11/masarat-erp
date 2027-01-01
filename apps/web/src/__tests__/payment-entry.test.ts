// @vitest-environment happy-dom

import React, { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { ProcessPaymentModal } from '@/components/bookings/ProcessPaymentModal';
import { ReceiptVoucherModal } from '@/components/payments/ReceiptVoucherModal';

vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'test' } }) }));
vi.mock('@masarat/firebase', () => ({ getApp: () => ({}) }));

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const modalProps = { agencyId: 'agency', onClose: () => {} };
const invoicePayment = createElement(ProcessPaymentModal, {
  ...modalProps, invoiceId: 'invoice', remainingDueHalalas: 2500,
});
const generalReceipt = createElement(ReceiptVoucherModal, modalProps);
const asyncCheck = { timeout: 15_000 };

function enter(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

it.each([
  ['invoice payment', invoicePayment, '/api/payments/record'],
  ['general receipt', generalReceipt, '/api/receipts/create'],
] as const)('%s submits cash to the selected cash drawer after a method change', async (_name, modal, endpoint) => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const account = (id: string, type: string) => ({ id, type, currency: 'SAR', isActive: true, nameAr: id });
  const fetchMock = vi.fn(async (path: string, options?: RequestInit) => {
    if (path === '/api/banking/accounts') {
      return Response.json({ accounts: [account('bank', 'bank'), account('cash-1', 'cash'), account('cash-2', 'petty_cash')] });
    }
    expect(path).toBe(endpoint);
    if (new Headers(options?.headers).get('X-Masarat-Delivery') === 'prepare') {
      return Response.json({ generation: 'a'.repeat(64), requiresReview: false });
    }
    return Response.json({ success: true, id: 'receipt', paymentId: 'payment', remainingDueHalalas: 0 });
  });
  vi.stubGlobal('fetch', fetchMock);
  const endpointCalls = () => fetchMock.mock.calls.filter(([path]) => path === endpoint);

  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  try {
    await act(async () => root.render(modal));

    const method = container.querySelector<HTMLSelectElement>('select[name="paymentMethod"]')!;
    const form = method.form!;
    await act(async () => {
      const customer = form.querySelector<HTMLInputElement>('input[name="customerNameAr"]');
      if (customer) {
        enter(customer, 'Test customer');
        enter(form.querySelector<HTMLInputElement>('input[name="amountSAR"]')!, '25');
      }
    });

    expect(method.value).toBe('');
    expect(method.checkValidity()).toBe(false);

    await act(async () => {
      method.value = 'bank_transfer';
      method.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await vi.waitFor(() => {
      expect(form.querySelector<HTMLSelectElement>('select:not([name])')?.value).toBe('bank');
    }, asyncCheck);

    // Simulate a native value change that has not reached the form controller.
    await act(async () => {
      method.value = 'cash';
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(form.textContent).toContain('Select the payment method again');
    }, asyncCheck);
    expect(endpointCalls()).toHaveLength(0);

    await act(async () => {
      method.value = 'cash';
      method.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const drawer = form.querySelector<HTMLSelectElement>('select:not([name])')!;
    expect(drawer.value).toBe('');
    await act(async () => {
      drawer.value = 'cash-2';
      drawer.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    await vi.waitFor(() => {
      const posts = endpointCalls().filter(([, options]) =>
        new Headers(options?.headers).get('X-Masarat-Delivery') !== 'prepare',
      );
      expect(posts).toHaveLength(1);
      expect(JSON.parse(String(posts[0]![1]?.body))).toMatchObject({
        amountHalalas: 2500, paymentMethod: 'cash', bankAccountId: 'cash-2',
      });
    }, asyncCheck);
  } finally {
    await act(async () => root.unmount());
  }
}, 30_000);
