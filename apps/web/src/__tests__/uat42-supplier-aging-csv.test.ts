import { describe, expect, it } from 'vitest';
import { serializeCSV } from '@/lib/csv-download';
import { supplierAgingCsvRows, supplierAgingReconciliationRows, type SupplierAgingReconciliation } from '@/lib/supplier-aging-report';

const asOf = '2026-12-30';
const totals = { current: 8000, days31_60: 0, days61_90: 0, days91plus: 0, unallocated: 0, total: 8000 };
const balances: SupplierAgingReconciliation = {
  supplierBalanceTotal: -15033,
  grossPayablesHalalas: 8000,
  recoverableHalalas: 23033,
  unlinkedVoucherNetHalalas: -10333,
  unassignedInvoiceCostHalalas: 88818,
  unassignedCostDocuments: [{ invoiceId: 'omit-this-internal-id', number: 'INV-001', amountHalalas: 88818 }],
  apGlBalance: 63452,
  difference: 78485,
  unexplainedDifference: 0,
  balanceSnapshotDate: asOf,
  historicalSnapshotAvailable: true,
};

describe('UAT-42 supplier aging CSV', () => {
  it.each([true, false])('preserves all signed control lines and only public invoice numbers (Arabic=%s)', isAr => {
    const supplier = { ...totals, supplierId: 'omit-this-supplier-id', supplierName: 'مورد "تجربة"', supplierType: 'travel' };
    const rows = supplierAgingCsvRows(asOf, [supplier], totals, balances, isAr);
    const reconciliation = supplierAgingReconciliationRows(balances, isAr);
    expect(reconciliation.map(([, value]) => value)).toEqual([8000, -23033, -15033, -10333, 88818, 63452, 0]);
    for (const [label, value] of reconciliation) {
      expect(rows).toContainEqual([label, value === null ? '' : value / 100]);
    }
    const csv = serializeCSV(rows);
    expect(csv).toContain('"مورد ""تجربة""","80"');
    expect(csv).toContain('"INV-001","888.18"');
    expect(csv).not.toContain('omit-this');
    expect(csv).toContain('"-230.33"');
    expect(csv).toContain('"-103.33"');
  });

  it('keeps a nonzero unexplained difference and a negative GL control balance', () => {
    const alternate = { ...balances, apGlBalance: -520, unexplainedDifference: -63972 };
    const csv = serializeCSV(supplierAgingCsvRows(asOf, [], totals, alternate, false));
    expect(csv).toContain('"Net trade AP (GL 2000)","-5.2"');
    expect(csv).toContain('"Unexplained difference","-639.72"');
  });

  it('reports only historical GL when the subledger snapshot is unavailable', () => {
    const historical = { ...balances, historicalSnapshotAvailable: false, unexplainedDifference: null };
    const csv = serializeCSV(supplierAgingCsvRows('2026-12-01', [], totals, historical, false));
    expect(csv).toContain('"As of","2026-12-01"');
    expect(csv).toContain('"Net trade AP (GL 2000)","634.52"');
    expect(csv).not.toMatch(/Unexplained difference|INV-001|230\.33|Aging totals/);
  });
});
