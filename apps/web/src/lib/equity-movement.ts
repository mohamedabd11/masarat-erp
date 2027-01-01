import { exactAmount, type statementLedger } from './statement-ledger';

type LedgerRows = Awaited<ReturnType<typeof statementLedger>>['rows'];

/** Reconciles posted equity + unclosed P&L, including closing transfers once.
 * This is a ledger bridge, not an inferred OCI/owner transaction classification.
 */
export function equityMovement(rows: LedgerRows) {
  const line = (code: string, nameAr: string, nameEn: string | null, opening: number, debit: number, credit: number, closing: number) => ({
    code, nameAr, nameEn, opening: exactAmount(opening), debit: exactAmount(debit), credit: exactAmount(credit),
    movement: exactAmount(credit - debit), closing: exactAmount(closing),
  });
  const result = rows.filter(row => row.type === 'equity').map(row =>
    line(row.code, row.nameAr, row.nameEn, row.openCredit - row.openDebit, row.periodDebit, row.periodCredit, row.balance));
  const pl = rows.filter(row => row.type === 'revenue' || row.type === 'expense');
  const sum = (values: number[]) => exactAmount(values.reduce((total, value) => total + BigInt(value), 0n).toString());
  result.push(line('unclosed-result', 'الربح / الخسارة غير المقفلة', 'Unclosed profit / loss',
    sum(pl.map(row => row.openCredit - row.openDebit)), sum(pl.map(row => row.periodDebit)),
    sum(pl.map(row => row.periodCredit)), sum(pl.map(row => row.totalCredit - row.totalDebit))));
  const totals = { opening: sum(result.map(row => row.opening)), movement: sum(result.map(row => row.movement)), closing: sum(result.map(row => row.closing)) };
  const difference = exactAmount(totals.closing - exactAmount(totals.opening + totals.movement));
  return { rows: result, totals, difference, reconciled: difference === 0 };
}
