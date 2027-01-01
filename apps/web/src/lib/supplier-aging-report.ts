import { reportTitle } from './report-catalog';

export interface SupplierAgingRow {
  supplierId:   string;
  supplierName: string;
  supplierType: string;
  current:      number;
  days31_60:    number;
  days61_90:    number;
  days91plus:   number;
  unallocated:  number;
  total:        number;
}

export interface AgingTotals {
  current:    number;
  days31_60:  number;
  days61_90:  number;
  days91plus: number;
  unallocated: number;
  total:      number;
}

export interface SupplierAgingReconciliation {
  supplierBalanceTotal: number;
  grossPayablesHalalas: number;
  recoverableHalalas: number;
  unlinkedVoucherNetHalalas: number;
  unassignedInvoiceCostHalalas: number;
  unassignedCostDocuments: { invoiceId: string; number: string; amountHalalas: number }[];
  apGlBalance: number;
  difference: number | null;
  unexplainedDifference: number | null;
  balanceSnapshotDate: string;
  historicalSnapshotAvailable: boolean;
}

export function supplierAgingReconciliationRows(data: SupplierAgingReconciliation, isAr: boolean): [string, number | null][] {
  const gl: [string, number] = [isAr ? 'صافي الذمم التجارية (حساب 2000)' : 'Net trade AP (GL 2000)', data.apGlBalance];
  if (!data.historicalSnapshotAvailable) return [gl];

  return [
    [isAr ? 'إجمالي الذمم في تقرير الأعمار' : 'Gross aged supplier payables', data.grossPayablesHalalas],
    [isAr ? 'طرح الأرصدة المستردة من الموردين' : 'Less supplier recoverables', data.recoverableHalalas === 0 ? 0 : -data.recoverableHalalas],
    [isAr ? 'صافي أرصدة الموردين' : 'Net supplier balances', data.supplierBalanceTotal],
    [isAr ? 'صافي قيود سندات الصرف بلا مورد مرتبط' : 'Net GL postings for vouchers without a supplier', data.unlinkedVoucherNetHalalas],
    [isAr ? 'تكاليف فواتير بلا مورد مرتبط بعد الإشعارات الدائنة' : 'Unassigned invoice costs after credit notes', data.unassignedInvoiceCostHalalas],
    gl,
    [isAr ? 'الفرق غير المفسر' : 'Unexplained difference', data.unexplainedDifference],
  ];
}

const agingAmounts = (row: AgingTotals) => [
  row.current, row.days31_60, row.days61_90, row.days91plus, row.unallocated, row.total,
].map(amount => amount / 100);

export function supplierAgingCsvRows(
  asOf: string,
  rows: SupplierAgingRow[],
  totals: AgingTotals,
  data: SupplierAgingReconciliation,
  isAr: boolean,
): (string | number)[][] {
  const history = data.historicalSnapshotAvailable;
  const csv: (string | number)[][] = [
    [reportTitle('ap', isAr)],
    [isAr ? 'كما في' : 'As of', asOf],
    [isAr ? 'العملة' : 'Currency', 'SAR'],
  ];
  if (history) {
    csv.push(
      [isAr ? 'أعمار ذمم الموردين' : 'Supplier aging detail'],
      isAr ? ['المورد','حالي (0–30)','31–60','61–90','91+','غير موزع','الإجمالي'] : ['Supplier','Current (0–30)','31–60','61–90','91+','Unallocated','Total'],
      ...rows.map(row => [row.supplierName, ...agingAmounts(row)]),
      [isAr ? 'إجمالي الأعمار' : 'Aging totals', ...agingAmounts(totals)],
    );
  } else {
    csv.push([isAr ? 'يعرض هذا التاريخ رصيد دفتر الأستاذ فقط. تاريخ لقطة الأعمار التفصيلية'
      : 'This date shows the general ledger balance only. Detailed aging snapshot date', data.balanceSnapshotDate]);
  }
  csv.push(
    [],
    [isAr ? 'مطابقة دفتر الأستاذ' : 'General ledger reconciliation'],
    ...supplierAgingReconciliationRows(data, isAr).map(([label, amount]) => [label, amount === null ? '' : amount / 100]),
  );
  if (history && data.unassignedCostDocuments.length) {
    csv.push(
      [],
      [isAr ? 'مرجع فاتورة بلا مورد مرتبط' : 'Unassigned invoice reference', isAr ? 'صافي التكلفة بعد الإشعارات الدائنة' : 'Net cost after credit notes'],
      ...data.unassignedCostDocuments.map(document => [document.number, document.amountHalalas / 100]),
    );
  }
  return csv;
}
