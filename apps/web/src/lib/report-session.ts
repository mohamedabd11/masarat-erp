export type OutputScope = 'standard' | 'manager' | 'trial' | 'ledger';
export const REPORT_DENIED = 'masarat:report-denied';

export function denialScope(path: string, status: number): OutputScope | 'session' | null {
  if (status !== 401 && status !== 403) return null;
  const { pathname, searchParams } = new URL(path, 'https://local.invalid');
  if (!pathname.startsWith('/api/reports/') && pathname !== '/api/accounting/trial-balance' &&
      pathname !== '/api/accounting/trial-balance/access') return null;
  if (status === 401) return 'session';
  if (pathname.startsWith('/api/accounting/')) return 'ledger';
  if (pathname.endsWith('-profitability')) return 'manager';
  if (pathname === '/api/reports/access') {
    const scope = searchParams.get('scope');
    if (scope === 'manager' || scope === 'trial') return scope;
  }
  return 'standard';
}
