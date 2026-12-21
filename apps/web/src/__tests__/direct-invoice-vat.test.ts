import { expect, it } from 'vitest';
import { directInvoiceVat } from '@/lib/direct-invoice-vat';

it('rounds at half a halala and keeps per-line zero VAT', () => {
  expect([0, 2, 3, 4, 10].map(n => directInvoiceVat(n, 15))).toEqual([0, 0, 0, 1, 2]);
  expect(directInvoiceVat(10000, 0)).toBe(0);
  expect(directInvoiceVat(10000, 5)).toBe(500);
});

it('avoids precision loss in a large intermediate product', () => {
  expect(directInvoiceVat(6000000000000003, 15)).toBe(900000000000000);
});

it('distinguishes invalid settings and amounts from a genuine zero', () => {
  for (const rate of [-1, 15.5, 101, NaN]) expect(directInvoiceVat(1, rate)).toBeNull();
  for (const net of [-1, 1.5, 2 ** 53]) expect(directInvoiceVat(net, 15)).toBeNull();
});
