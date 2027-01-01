import{expect,it}from'vitest';
import{trialBalanceColumns,sumDirectTrialBalanceColumns,TRIAL_BALANCE_COLUMNS}from'@/lib/trial-balance-totals';
it('matches the four pairs in the user-provided illustrative totals-and-balances example',()=>{
 const row={openDebit:4_600_000_000,openCredit:79_333_300,periodDebit:18_340_000,periodCredit:14_715_400,totalDebit:4_618_340_000,totalCredit:94_048_700};
 const c=trialBalanceColumns(row);expect(TRIAL_BALANCE_COLUMNS.map(k=>c[k]/100)).toEqual([46_000_000,793_333,183_400,147_154,46_183_400,940_487,45_242_913,0]);expect(c.totalDebit-c.totalCredit).toBe(c.openDebit-c.openCredit+c.periodDebit-c.periodCredit);
});
it('retains both sides of movements and balances per direct account without netting the whole ledger to zero',()=>{
 const debit={openDebit:11000,openCredit:0,periodDebit:2500,periodCredit:1000,totalDebit:13500,totalCredit:1000};
 const credit={openDebit:0,openCredit:11000,periodDebit:1000,periodCredit:2500,totalDebit:1000,totalCredit:13500};
 expect(sumDirectTrialBalanceColumns([debit,credit])).toEqual({openDebit:11000,openCredit:11000,periodDebit:3500,periodCredit:3500,totalDebit:14500,totalCredit:14500,balanceDebit:12500,balanceCredit:12500});
 expect(sumDirectTrialBalanceColumns([]).balanceDebit).toBe(0);
});
