import { exactAmount, type statementLedger } from './statement-ledger';

type Line = { code: string; nameAr: string; nameEn: string; amount: number };

export function cashFlowFromLedger({ rows, exchangeRateEffect, mixedFinancingCount }: Awaited<ReturnType<typeof statementLedger>>,
  period: { from: string; to: string }) {
  let cashAndBankChange = 0, netIncome = 0;
  const adjustments: { code: string; labelAr: string; labelEn: string; amount: number }[] = [];
  const investing: Line[] = [], financing: Line[] = [], unclassified: Line[] = [];
  for (const row of rows) {
    const { code, type, subType, nameAr } = row;
    const legacy = !['current_asset','non_current_asset','current_liability','non_current_liability','equity'].includes(subType ?? '');
    const amount = row.periodCredit - row.periodDebit;
    if (!amount) continue;
    const nameEn = row.nameEn ?? nameAr;
    const line = { code, nameAr, nameEn, amount };
    // Only settled cash and bank accounts. POS and cheques are receivables
    // until settlement. Other 11xx accounts include AR, advances and prepaids.
    if (type === 'asset' && (code === '1100' || code === '1110')) {
      cashAndBankChange -= amount;
    } else if (type === 'revenue' || type === 'expense') {
      netIncome += amount;
    } else if (type === 'asset' && (subType === 'non_current_asset' || (legacy && code.startsWith('16')))) {
      investing.push(line);
    } else if ((type === 'liability' && (subType === 'non_current_liability' || (legacy && /^2[6-9]/.test(code))))
        || (type === 'equity' && (subType === 'equity' || (legacy && code.startsWith('31'))))) {
      financing.push(line);
    } else if ((type === 'asset' && (subType === 'current_asset' || (legacy && (['1115', '1120', '1125', '1130', '1140'].includes(code) || /^1[234]/.test(code)))))
        || (type === 'liability' && (subType === 'current_liability' || (legacy && (/^2[0-5]/.test(code) || code === '3201'))))) {
      adjustments.push({ code, labelAr: 'التغير في ' + nameAr, labelEn: 'Change in ' + nameEn, amount });
    } else {
      unclassified.push(line);
    }
  }
  if (exchangeRateEffect) {
    adjustments.push({
      code: 'cash-revaluation', labelAr: 'استبعاد فروق إعادة تقييم النقدية', labelEn: 'Exclude cash revaluation gains and losses',
      amount: -exchangeRateEffect,
    });
  }
  const sum = (lines: { amount: number }[]) => exactAmount(lines.reduce((s, l) => s + l.amount, 0));
  const operatingTotal = exactAmount(exactAmount(netIncome) + sum(adjustments));
  const netCashChange = exactAmount(operatingTotal + sum(investing) + sum(financing));
  const difference = exactAmount(exactAmount(cashAndBankChange) - exactAmount(netCashChange + exchangeRateEffect));
  return {
    period,
    operating: { netIncome, adjustments, total: operatingTotal },
    investing: { lines: investing, total: sum(investing) },
    financing: { lines: financing, total: sum(financing) },
    netCashChange, exchangeRateEffect, cashAndBankChange, difference, unclassified, mixedFinancingCount,
    isReconciled: difference === 0 && unclassified.length === 0 && mixedFinancingCount === 0,
  };
}
