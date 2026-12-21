import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { useProcessPayment } from '@/hooks/useCloudFunctions';
import { PrintableReceiptVoucher } from '@/components/payments/PrintableReceiptVoucher';

vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'test' } }) }));
vi.mock('@masarat/firebase', () => ({ getApp: () => ({}) }));
const language = vi.hoisted(() => ({ locale: 'ar' }));
vi.mock('next-intl', () => ({ useLocale: () => language.locale }));

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the payment key after a lost response and rotates it after success', async () => {
  let send!: ReturnType<typeof useProcessPayment>['processPayment'];
  function Probe() {
    send = useProcessPayment().processPayment;
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  const keys: string[] = [];
  const prepared: string[] = [];
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const body = JSON.parse(String(init.body));
    if (headers.get('X-Masarat-Delivery') === 'prepare') {
      prepared.push(body.request.idempotencyKey);
      return Response.json({ generation: 'a'.repeat(64), requiresReview: false });
    }
    expect(headers.get('X-Masarat-Delivery')).toBe('v2');
    expect(headers.get('X-Masarat-Generation')).toBe('a'.repeat(64));
    keys.push(body.idempotencyKey);
    if (keys.length === 1) throw new Error('network');
    return Response.json({ success: true, paymentId: 'payment' });
  });
  const input = { invoiceId: 'inv', agencyId: 'agency', paymentMethod: 'cash' as const, amountHalalas: 500 };
  await expect(send(input)).rejects.toThrow();
  await send(input);
  await send(input);
  expect(keys).toHaveLength(3);
  expect(prepared).toEqual([keys[0], keys[2]]);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});

it.each([
  ['ar', 'سند قبض معكوس', 'سند استرداد', 'أُعيد إلى'],
  ['en', 'Reversed Receipt', 'Refund Voucher', 'Refunded to'],
])('distinguishes the reversed original and its refund in %s print output', (locale, reversed, refund, recipient) => {
  vi.stubGlobal('React', React);
  language.locale = locale;
  const data = {
    agency: { nameAr: 'وكالة', nameEn: 'Agency' }, customer: { nameAr: 'عميل', nameEn: 'Customer' },
    issuedDate: new Date('2026-01-01'), paymentId: 'payment', voucherNumber: 'RCT-001',
    amountHalalas: 3_000, invoiceNumber: 'INV-1', paymentMethod: 'cash',
  };
  const original = renderToStaticMarkup(createElement(PrintableReceiptVoucher, { data: { ...data, reversed: true } }));
  const reversal = renderToStaticMarkup(createElement(PrintableReceiptVoucher, { data: { ...data, isRefund: true } }));
  expect(original).toContain('RCT-001');
  expect(original).toContain(reversed);
  expect(reversal).toContain(refund);
  expect(reversal).toContain(recipient);
});
