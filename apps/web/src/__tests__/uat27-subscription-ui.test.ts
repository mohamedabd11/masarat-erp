// @vitest-environment happy-dom
import React, { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SubscriptionProvider, useSubscription } from '@/providers/SubscriptionProvider';
import { SubscriptionExpiredOverlay } from '@/components/layout/SubscriptionExpiredOverlay';
import { SectionAccess } from '@/components/ui/SectionAccess';
import { notifyDataChange } from '@/lib/data-refresh';
vi.mock('next-intl', () => ({ useLocale: () => 'en' }));
vi.mock('firebase/auth', () => ({ getAuth: () => ({ currentUser: { getIdToken: async () => 'fixture-token' } }) }));
vi.mock('@masarat/firebase', () => ({ getApp: () => ({}), useAuth: () => ({ user: { uid: 'fixture', agencyId: 'fixture-agency', claims: { role: 'owner' } }, loading: false }) }));
let root: Root, container: HTMLDivElement;
function Portal() { const { isExpired } = useSubscription(); return isExpired ? createElement(SubscriptionExpiredOverlay) : createElement(SectionAccess, { feature: 'quotes' } as React.ComponentProps<typeof SectionAccess>, createElement('p', null, 'Private quotes fixture')); }
beforeEach(() => { vi.stubGlobal('React', React); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); container = document.body.appendChild(document.createElement('div')); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });
it('renders a suspended account portal after business context is denied, then restores the saved trial without a blank screen', async () => {
 let suspended = true;
 const fetchMock = vi.fn(async (path: string) => {
  if (path === '/api/auth/account-status') return Response.json({ agency: { nameAr: 'Fixture agency', plan: 'trial', subscriptionStatus: 'suspended' } });
  if (suspended) return Response.json({ error: 'حساب الوكالة موقوف أو انتهى اشتراكه — يرجى التواصل مع الدعم' }, { status: 403 });
  if (path === '/api/agencies/my-features') return Response.json({ overrides: [] });
  return Response.json({ agency: { nameAr: 'Fixture agency', plan: 'trial', subscriptionStatus: 'trial', trialEndDate: '2099-01-01' }, user: { role: 'owner', permissions: null } });
 });
 vi.stubGlobal('fetch', fetchMock);
 await act(async () => root.render(createElement(SubscriptionProvider, null, createElement(Portal))));
 await vi.waitFor(() => expect(container.textContent).toContain('System Access Suspended'));
 expect(container.textContent).not.toContain('Private quotes fixture');
 expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/api/settings?view=context', '/api/auth/account-status']);
 suspended = false;
 await act(async () => notifyDataChange('/api/settings', 'PATCH'));
 await vi.waitFor(() => expect(container.textContent).toContain('Private quotes fixture'));
 expect(container.textContent).not.toContain('System Access Suspended');
});
it('revokes and restores an already-open quote page from the platform override without modifying records', async () => {
 let revoked = false;
 vi.stubGlobal('fetch', vi.fn(async (path: string) => path === '/api/agencies/my-features'
  ? Response.json({ overrides: revoked ? [{ featureKey: 'quotes', overrideType: 'revoke' }] : [] })
  : Response.json({ agency: { nameAr: 'Fixture', plan: 'active', subscriptionStatus: 'active', subscriptionEndDate: '2099-01-01' }, user: { role: 'owner', permissions: null } })));
 await act(async () => root.render(createElement(SubscriptionProvider, null, createElement(Portal))));
 await vi.waitFor(() => expect(container.textContent).toContain('Private quotes fixture'));
 revoked = true;
 await act(async () => notifyDataChange('/api/settings', 'PATCH'));
 await vi.waitFor(() => expect(container.textContent).toContain('You do not have permission'));
 expect(container.textContent).not.toContain('Private quotes fixture');
 revoked = false;
 await act(async () => notifyDataChange('/api/settings', 'PATCH'));
 await vi.waitFor(() => expect(container.textContent).toContain('Private quotes fixture'));
});
