// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { scheduleOptionalRefresh } from '@/lib/optional-refresh';
import { resetAuthSync, syncAuthSession } from '@/lib/auth-sync-session';
import { notifyDataChange } from '@/lib/data-refresh';
import { useNotifications } from '@/hooks/useNotifications';
const state = vi.hoisted(() => ({ user: { uid: 'A', agencyId: 'agency-A', claims: { role: 'owner' } }, api: vi.fn() }));
vi.mock('@masarat/firebase', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('@/lib/api-client', () => ({ apiFetch: (...args: unknown[]) => state.api(...args) }));
let stops: (() => void)[] = [], root: Root | null = null, host: HTMLDivElement;
const signal = () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); };
beforeEach(() => {
  vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); resetAuthSync(); state.api.mockReset();
  state.user = { uid: 'A', agencyId: 'agency-A', claims: { role: 'owner' } };
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  host = document.body.appendChild(document.createElement('div'));
});
afterEach(async () => { stops.forEach(stop => stop()); stops = []; if (root) await act(async () => root!.unmount()); root = null; document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); resetAuthSync(); });
it('does not introduce polling at five or fifteen idle minutes', async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => true); stops.push(scheduleOptionalRefresh(load, ['finance', 'hr', 'settings']));
  await vi.advanceTimersByTimeAsync(0); await vi.advanceTimersByTimeAsync(300000); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600000); expect(load).toHaveBeenCalledTimes(1);
});
it('coalesces focus/visibility and limits healthy optional rechecks to one per thirty seconds', async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => true); stops.push(scheduleOptionalRefresh(load, ['service-types']));
  await vi.advanceTimersByTimeAsync(0); signal(); await vi.advanceTimersByTimeAsync(29999); signal(); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1); signal(); await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(2);
});
it('defers hidden/offline mutations and refreshes on return without sharing any previous data', async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => true); stops.push(scheduleOptionalRefresh(load, ['finance', 'settings'])); await vi.advanceTimersByTimeAsync(0);
  Object.defineProperty(document, 'hidden', { configurable: true, value: true }); notifyDataChange('/api/settings', 'PATCH');
  await vi.advanceTimersByTimeAsync(900000); expect(load).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, 'hidden', { configurable: true, value: false }); signal(); await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(2);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); notifyDataChange('/api/invoices', 'POST'); await vi.advanceTimersByTimeAsync(900000); expect(load).toHaveBeenCalledTimes(2);
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(3);
});
it('listens once to overlapping mutation topics and never overlaps requests', async () => {
  vi.useFakeTimers(); let resolve!: (ok: boolean) => void;
  const pending = new Promise<boolean>(done => { resolve = done; });
  const load = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(true);
  stops.push(scheduleOptionalRefresh(load, ['finance', 'hr', 'settings']));
  notifyDataChange('/api/salary-payments', 'POST'); notifyDataChange('/api/settings', 'PATCH'); signal(); expect(load).toHaveBeenCalledTimes(1);
  resolve(true); await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(2);
});
it('backs off failures and does not loop on an invalidation raised by the failed request itself', async () => {
  vi.useFakeTimers(); const load = vi.fn(async () => { notifyDataChange('/api/settings', 'PATCH'); return false; });
  stops.push(scheduleOptionalRefresh(load, ['settings'])); await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(59999); signal(); expect(load).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1); signal(); await vi.advanceTimersByTimeAsync(0); expect(load).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(119999); signal(); expect(load).toHaveBeenCalledTimes(2);
});
it('aborts cleanup and leaves no listeners or delayed polling', async () => {
  vi.useFakeTimers(); let received!: AbortSignal; const load = vi.fn(async (s: AbortSignal) => { received = s; return new Promise<boolean>(() => {}); });
  const stop = scheduleOptionalRefresh(load, ['finance']); stop(); expect(received.aborted).toBe(true); signal(); notifyDataChange('/api/invoices', 'POST'); await vi.advanceTimersByTimeAsync(900000); expect(load).toHaveBeenCalledTimes(1);
});
it('coalesces bootstrap remounts but returns no stored profile or authorization payload', async () => {
  const send = vi.fn(async () => ({ agencyCreated: false, userCreated: false, user: { private: 'discard-me' } }));
  const first = syncAuthSession('A:agency-A:owner:login-1', send); expect(syncAuthSession('A:agency-A:owner:login-1', send)).toBe(first);
  await expect(first).resolves.toBeUndefined(); await syncAuthSession('A:agency-A:owner:login-1', send); expect(send).toHaveBeenCalledTimes(1);
});
it('never reuses a previous identity, agency, role or login marker after switching or signing out', async () => {
  const send = vi.fn(async () => ({})); for (const identity of ['A:agency-A:owner:1', 'B:agency-B:owner:1', 'A:agency-A:owner:1', 'A:agency-B:owner:1', 'A:agency-B:agent:1', 'A:agency-B:agent:2']) await syncAuthSession(identity, send);
  expect(send).toHaveBeenCalledTimes(6); resetAuthSync(); await syncAuthSession('A:agency-B:agent:2', send); expect(send).toHaveBeenCalledTimes(7);
});
it('invalidates the account context once after real bootstrap creation, not after an unchanged sync', async () => {
  const notify = vi.fn(), created = vi.fn(async () => ({ userCreated: true }));
  await syncAuthSession('created', created, notify); await syncAuthSession('created', created, notify);
  expect(notify).toHaveBeenCalledTimes(1); await syncAuthSession('existing', async () => ({}), notify); expect(notify).toHaveBeenCalledTimes(1);
});
it('allows a failed bootstrap to retry and ignores late bootstrap notifications from the previous identity', async () => {
  const failure = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({}); await expect(syncAuthSession('A', failure)).rejects.toThrow('offline'); await syncAuthSession('A', failure); expect(failure).toHaveBeenCalledTimes(2);
  let resolve!: (value: { agencyCreated: boolean }) => void; const notify = vi.fn(); const old = syncAuthSession('old', () => new Promise(done => { resolve = done; }), notify);
  await Promise.resolve(); await syncAuthSession('new', async () => ({})); resolve({ agencyCreated: true }); await old; expect(notify).not.toHaveBeenCalled();
});
function Notifications({ enabled = true }: { enabled?: boolean }) { const s = useNotifications('en', enabled); return <p>{s.notifications.map(x => x.id).join(',')}</p>; }
it('masks old notification scope immediately and aborts a late response on identity change', async () => {
  let first!: (value: unknown) => void, second!: (value: unknown) => void;
  state.api.mockReturnValueOnce(new Promise(done => { first = done; })).mockReturnValueOnce(new Promise(done => { second = done; }));
  root = createRoot(host); await act(async () => root!.render(<Notifications />)); const oldSignal = state.api.mock.calls[0]![1].signal as AbortSignal;
  state.user = { uid: 'B', agencyId: 'agency-B', claims: { role: 'owner' } }; await act(async () => root!.render(<Notifications />)); expect(oldSignal.aborted).toBe(true);
  await act(async () => first({ notifications: [{ id: 'A-private' }] })); expect(host.textContent).not.toContain('A-private');
  await act(async () => second({ notifications: [{ id: 'B-own' }] })); expect(host.textContent).toBe('B-own');
  await act(async () => root!.render(<Notifications enabled={false} />)); expect(host.textContent).toBe('');
});
it('does not request notifications before account verification, after suspension or while disabled', async () => {
  state.api.mockResolvedValue({ notifications: [] }); root = createRoot(host); await act(async () => root!.render(<Notifications enabled={false} />)); expect(state.api).not.toHaveBeenCalled();
  await act(async () => root!.render(<Notifications />)); expect(state.api).toHaveBeenCalledTimes(1);
});
