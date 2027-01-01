import { AsyncLocalStorage } from 'node:async_hooks';

interface TenantStore {
  agencyId?: string;
  service?: 'platform-admin' | 'scheduled-job';
}

const storage = new AsyncLocalStorage<TenantStore>();

/**
 * Start synchronously, before authentication's first await. The caller captures
 * this request-local lease in its await continuation. Grant it only after every
 * identity/account/permission check succeeds; a failed check leaves it empty.
 * Never reuse a lease or a verified authorization decision between requests.
 */
export function beginRequestScope() {
  const lease: TenantStore = {};
  storage.enterWith(lease);
  return {
    authorizeTenant(agencyId: string) {
      if (!agencyId.trim()) throw new Error('Missing agency context');
      lease.agencyId = agencyId;
    },
    authorizeService(service: NonNullable<TenantStore['service']>) {
      lease.service = service;
    },
  };
}

/** The current request's agencyId, or undefined when no context is bound. */
export function getTenantAgencyId(): string | undefined {
  return storage.getStore()?.agencyId;
}

export function hasServiceContext(): boolean {
  return !!storage.getStore()?.service;
}

/** Run `fn` inside an explicit tenant scope (useful for jobs/tests). */
export function runWithTenant<T>(agencyId: string, fn: () => PromiseLike<T>): Promise<T> {
  if (!agencyId.trim()) return Promise.reject(new Error('Missing agency context'));
  // Await inside run: Drizzle builders are lazy thenables. Returning a builder
  // and awaiting it outside would execute after the tenant scope has ended.
  return storage.run({ agencyId }, async () => await fn());
}
