import { describe, expect, it } from 'vitest';
import { denialScope } from '@/lib/report-session';

describe('report session invalidation', () => {
  it.each([
    ['/api/reports/pl?from=2026-01-01', 403, 'standard'],
    ['/api/reports/booking-profitability?groupBy=month', 403, 'manager'],
    ['/api/reports/supplier-profitability', 403, 'manager'],
    ['/api/reports/access?scope=manager', 403, 'manager'],
    ['/api/reports/access?scope=trial', 403, 'trial'],
    ['/api/accounting/trial-balance/access?scope=ledger', 403, 'ledger'],
    ['/api/accounting/trial-balance?asOf=2026-01-01', 401, 'session'],
    ['/api/reports/pl', 503, null],
    ['/api/reports/access?scope=standard', 200, null],
    ['/api/accounting/coa', 403, null],
  ] as const)('classifies %s with %d', (path, status, expected) => {
    expect(denialScope(path, status)).toBe(expected);
  });
});
