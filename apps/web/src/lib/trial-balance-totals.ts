/** Sum direct account rows, never hierarchy rows that repeat child balances. */
export function totalTrialBalanceRows(
  rows: readonly { totalDebit: number; totalCredit: number }[],
) {
  return rows.reduce((totals, row) => ({
    debit: totals.debit + row.totalDebit,
    credit: totals.credit + row.totalCredit,
    balanceDebit: totals.balanceDebit + Math.max(0, row.totalDebit - row.totalCredit),
    balanceCredit: totals.balanceCredit + Math.max(0, row.totalCredit - row.totalDebit),
  }), { debit: 0, credit: 0, balanceDebit: 0, balanceCredit: 0 });
}

import type { TrialBalanceAmounts } from './coa-hierarchy';
export const TRIAL_BALANCE_COLUMNS = ['openDebit','openCredit','periodDebit','periodCredit','totalDebit','totalCredit','balanceDebit','balanceCredit'] as const;
export function trialBalanceColumns(row: TrialBalanceAmounts) {
  return { openDebit:row.openDebit,openCredit:row.openCredit,periodDebit:row.periodDebit,periodCredit:row.periodCredit,totalDebit:row.totalDebit,totalCredit:row.totalCredit,
    balanceDebit:Math.max(0,row.totalDebit-row.totalCredit),balanceCredit:Math.max(0,row.totalCredit-row.totalDebit) };
}
/** Pass direct ledger rows only: hierarchy summaries repeat their descendants. */
export function sumDirectTrialBalanceColumns(rows:readonly TrialBalanceAmounts[]) {
  const totals=trialBalanceColumns({openDebit:0,openCredit:0,periodDebit:0,periodCredit:0,totalDebit:0,totalCredit:0});
  for(const row of rows){const amounts=trialBalanceColumns(row);for(const key of TRIAL_BALANCE_COLUMNS)totals[key]+=amounts[key];}
  return totals;
}
