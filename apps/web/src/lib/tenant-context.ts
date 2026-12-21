import { AsyncLocalStorage } from 'node:async_hooks';

interface TenantStore {
  agencyId: string;
}

const storage = new AsyncLocalStorage<TenantStore>();

// Legacy binding only affects this async chain. A caller awaiting verifyAuth
// may resume in its original context. Use runWithTenant around the actual work.
export function setTenantContext(agencyId: string): void {
  if (agencyId) storage.enterWith({ agencyId });
}

/** The current request's agencyId, or undefined when no context is bound. */
export function getTenantAgencyId(): string | undefined {
  return storage.getStore()?.agencyId;
}

/** Run `fn` inside an explicit tenant scope (useful for jobs/tests). */
export function runWithTenant<T>(agencyId: string, fn: () => T): T {
  return storage.run({ agencyId }, fn);
}
