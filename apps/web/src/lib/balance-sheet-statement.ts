import { exactAmount, type statementLedger } from './statement-ledger';

export function balanceSheetFromLedger({ rows, accounts }: Awaited<ReturnType<typeof statementLedger>>, asOf: string) {
  const section = (type: 'asset' | 'liability' | 'equity') => rows.filter(r => r.type === type)
    .map(r => ({ code: r.code, nameAr: r.nameAr, nameEn: r.nameEn, debit: r.totalDebit,
      credit: r.totalCredit, balance: r.balance, synthetic: false }));
  const assets = section('asset'), liabilities = section('liability'), equity = section('equity');
  // Closed profit has already moved to retained earnings. Only open P&L
  // balances belong in the synthetic line.
  const netProfit = exactAmount(rows.reduce((sum, r) => sum +
    (r.type === 'revenue' ? r.balance : r.type === 'expense' ? -r.balance : 0), 0));
  if (netProfit !== 0) equity.push({
    code: '3900', nameAr: 'صافي الربح / الخسارة', nameEn: 'Net Profit / Loss', synthetic: true,
    debit: Math.max(0, -netProfit), credit: Math.max(0, netProfit), balance: netProfit,
  });
  const sum = (lines: typeof assets) => exactAmount(lines.reduce((s, l) => s + l.balance, 0));
  const totalAssets = sum(assets), totalLiabilities = sum(liabilities), totalEquity = sum(equity);
  const totalLiabilitiesAndEquity = exactAmount(totalLiabilities + totalEquity);
  return {
    asOf, accounts, assets, totalAssets, liabilities, totalLiabilities, equity, totalEquity, netProfit,
    totalLiabilitiesAndEquity, balanced: totalAssets === totalLiabilitiesAndEquity,
  };
}
