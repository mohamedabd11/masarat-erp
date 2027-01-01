import { afterEach, describe, expect, it, vi } from 'vitest';
import { directLineErrors } from '@/lib/direct-invoice-validation';
import { roleCanWrite } from '@/lib/role-write-access';
import { retryRead } from '@/lib/retry-read';

const line = { descriptionAr: 'Synthetic service', quantity: 2, unitPrice: '100', unitDiscount: '20' };
afterEach(() => { vi.useRealTimers(); });
describe('direct invoice field validation before submission', () => {
  it('accepts the 2 × (100 − 20) line without changing its amount', () => expect(Object.values(directLineErrors(line))).not.toContain(true));
  it('rejects discount beyond price and negative discounts', () => {
    expect(directLineErrors({ ...line, unitDiscount: '101' }).discount).toBe(true);
    expect(directLineErrors({ ...line, unitDiscount: '-1' }).discount).toBe(true);
    expect(directLineErrors({ ...line, unitDiscount: '100' }).discount).toBe(false);
  });
  it('rejects missing description, fractional quantity and unsafe amounts', () => {
    expect(directLineErrors({ ...line, descriptionAr: ' ' }).description).toBe(true);
    expect(directLineErrors({ ...line, quantity: 1.5 }).quantity).toBe(true);
    expect(directLineErrors({ ...line, quantity: NaN }).quantity).toBe(true);
    expect(directLineErrors({ ...line, unitPrice: '' }).price).toBe(true);
    expect(directLineErrors({ ...line, unitPrice: 'Infinity' }).price).toBe(true);
    expect(directLineErrors({ ...line, unitPrice: '9007199254740991' }).price).toBe(true);
  });
});
describe('write affordance role ceiling', () => {
  it('keeps viewer and unknown identities read-only', () => {
    expect(roleCanWrite('viewer')).toBe(false); expect(roleCanWrite('')).toBe(false); expect(roleCanWrite('invented')).toBe(false);
  });
  it('permits existing operational and financial writers, subject to section permission', () => {
    expect(roleCanWrite('agent')).toBe(true); expect(roleCanWrite('accountant')).toBe(true); expect(roleCanWrite('owner')).toBe(true);
  });
});
describe('bounded retry for a read only', () => {
  it('recovers once from HTTP 500 and returns the same balance payload', async () => {
    vi.useFakeTimers(); const value = { outstanding: 219050 }, read = vi.fn().mockRejectedValueOnce({ status: 500 }).mockResolvedValue(value);
    const promise = retryRead(read); await vi.runAllTimersAsync(); expect(await promise).toBe(value); expect(read).toHaveBeenCalledTimes(2);
  });
  it('does not hide a persistent server failure or loop', async () => {
    vi.useFakeTimers(); const error = { status: 503 }, read = vi.fn().mockRejectedValue(error), result = expect(retryRead(read)).rejects.toBe(error);
    await vi.runAllTimersAsync(); await result; expect(read).toHaveBeenCalledTimes(2);
  });
  it.each([401, 403, 404, 409, 422])('never retries HTTP %s', async status => {
    const error = { status }, read = vi.fn().mockRejectedValue(error); await expect(retryRead(read)).rejects.toBe(error); expect(read).toHaveBeenCalledOnce();
  });
  it('cancels a pending retry when its identity/view is disposed', async () => {
    vi.useFakeTimers(); const c = new AbortController(), read = vi.fn().mockRejectedValue(new TypeError('network'));
    const result = expect(retryRead(read, c.signal)).rejects.toMatchObject({ name: 'AbortError' }); await Promise.resolve(); c.abort(); await result;
    await vi.runAllTimersAsync(); expect(read).toHaveBeenCalledOnce();
  });
});
