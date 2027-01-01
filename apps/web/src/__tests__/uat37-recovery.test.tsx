// @vitest-environment happy-dom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SubscriptionProvider, useSubscription } from '@/providers/SubscriptionProvider';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { AccountWorkspace } from '@/components/layout/AccountWorkspace';
import { notifyDataChange } from '@/lib/data-refresh';
import { scheduleAccountRefresh } from '@/lib/account-refresh';
const state = vi.hoisted(() => ({ user: { uid: 'owner-a', agencyId: 'agency-a', claims: { role: 'owner' } } }));
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'synthetic-token' } }) }));
vi.mock('@masarat/firebase', () => ({ getApp: () => ({}), useAuth: () => ({ user: state.user, loading: false }) }));
let root: Root, host: HTMLDivElement;
const context = (overrides: object[] = [], role = 'owner') => ({ agency: { nameAr: 'Synthetic', subscriptionStatus: 'active', plan: 'active', subscriptionEndDate: '2099-01-01' }, user: { role, permissions: null }, overrides });
function Form() {
  const [reference, setReference] = useState('');
  const { canWrite } = useSubscription();
  return <form onSubmit={event => event.preventDefault()}><input aria-label="reference" value={reference} onChange={event => setReference(event.target.value)} /><button disabled={!canWrite('invoices')}>Save</button></form>;
}
function Portal() { return <AccountWorkspace><SectionAccess feature="invoices"><Form /></SectionAccess></AccountWorkspace>; }
const mount = () => act(async () => root.render(<SubscriptionProvider><Portal /></SubscriptionProvider>));
const tick = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
const change = () => act(async () => notifyDataChange('/api/settings', 'PATCH'));
function input() { return host.querySelector('input')!; }
function fill(value: string) { const field = input(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); }
function click(label: string) { [...host.querySelectorAll('button')].find(button => button.textContent === label)!.click(); }
beforeEach(() => {
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  state.user = { uid: 'owner-a', agencyId: 'agency-a', claims: { role: 'owner' } };
  host = document.body.appendChild(document.createElement('div')); root = createRoot(host);
});
afterEach(async () => { vi.useRealTimers(); await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });
it('retains the same form node through an outage, blocks it and requires explicit resume after verification', async () => {
  let offline = false;
  const fetcher = vi.fn(async (_path: string) => { if (offline) throw new TypeError('Offline'); return Response.json(context()); });
  vi.stubGlobal('fetch', fetcher); await mount(); await tick();
  await act(async () => fill('REFERENCE-37')); const original = input();
  offline = true; await change(); await tick();
  expect(input()).toBe(original); expect(input().value).toBe('REFERENCE-37');
  expect(input().closest('[hidden]')).not.toBeNull(); expect(host.querySelector('form button')!.hasAttribute('disabled')).toBe(true);
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Unable to connect');
  offline = false; await act(async () => click('Retry')); await tick();
  expect(input().closest('[hidden]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('nothing is sent automatically');
  await act(async () => click('Resume'));
  expect(input()).toBe(original); expect(input().value).toBe('REFERENCE-37'); expect(input().closest('[hidden]')).toBeNull();
  expect(fetcher.mock.calls.every(call => !String(call[0]).includes('my-features'))).toBe(true);
});
it.each([401, 403])('destroys a draft on confirmed authorization rejection %i', async status => {
  let rejected = false;
  vi.stubGlobal('fetch', vi.fn(async () => rejected ? Response.json({ error: 'denied' }, { status }) : Response.json(context())));
  await mount(); await tick(); await act(async () => fill('do-not-restore')); rejected = true; await change(); await tick();
  expect(host.querySelector('input')).toBeNull(); expect(host.textContent).not.toContain('do-not-restore');
  rejected = false; await change(); await tick(); await act(async () => click('Resume'));
  expect(input().value).toBe('');
});
it('destroys a draft after a confirmed context denial even if the account-status fallback fails with 503', async () => {
  let rejected = false;
  vi.stubGlobal('fetch', vi.fn(async (path: string) => rejected
    ? Response.json({ error: 'unavailable' }, { status: path.includes('account-status') ? 503 : 403 })
    : Response.json(context())));
  await mount(); await tick(); await act(async () => fill('confirmed-denial')); rejected = true; await change(); await tick();
  expect(host.querySelector('input')).toBeNull();
  rejected = false; await change(); await tick(); await act(async () => click('Resume'));
  expect(input().value).toBe('');
});
it('destroys the previous agency draft immediately when identity changes during an outage', async () => {
  let offline = false;
  vi.stubGlobal('fetch', vi.fn(async () => { if (offline) throw new TypeError('Offline'); return Response.json(context()); }));
  await mount(); await tick(); await act(async () => fill('agency-a-private')); offline = true; await change(); await tick();
  state.user = { uid: 'owner-b', agencyId: 'agency-b', claims: { role: 'owner' } }; await mount(); await tick();
  expect(host.querySelector('input')).toBeNull();
  offline = false; await change(); await tick(); await act(async () => click('Resume'));
  expect(input().value).toBe('');
});
it('destroys a revoked feature draft and does not bring it back after restoring the permission', async () => {
  let revoked = false;
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(context(revoked ? [{ featureKey: 'invoices', overrideType: 'revoke' }] : []))));
  await mount(); await tick(); await act(async () => fill('revoked-draft')); revoked = true; await change(); await tick();
  expect(host.querySelector('input')).toBeNull(); expect(host.textContent).toContain('do not have permission');
  revoked = false; await change(); await tick(); expect(input().value).toBe('');
});
it('does not mount private content when the first account request fails', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Offline'); })); await mount(); await tick();
  expect(host.querySelector('input')).toBeNull(); expect(host.textContent).toContain('Unable to connect');
});
it('uses one context request per healthy active 30s check, deduplicates focus/visibility and pauses hidden/offline tabs', async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => true); const stop = scheduleAccountRefresh(load);
  await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_000); expect(load).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(2);
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  await vi.advanceTimersByTimeAsync(90_000); expect(load).toHaveBeenCalledTimes(2);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(3);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  await vi.advanceTimersByTimeAsync(90_000); expect(load).toHaveBeenCalledTimes(3);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(4); stop();
});
it('backs off failed checks and aborts pending work on cleanup', async () => {
  vi.useFakeTimers(); const signals: AbortSignal[] = [];
  const load = vi.fn(async (signal: AbortSignal) => { signals.push(signal); return false; }); const stop = scheduleAccountRefresh(load);
  await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(59_999); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(119_999); expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledTimes(3); stop();
  await vi.advanceTimersByTimeAsync(500_000); expect(load).toHaveBeenCalledTimes(3);
  let resolve!: (ok: boolean) => void;
  const pending = new Promise<boolean>(done => { resolve = done; });
  const second = scheduleAccountRefresh(async signal => { signals.push(signal); return pending; });
  second(); expect(signals.at(-1)!.aborted).toBe(true); resolve(true);
});
