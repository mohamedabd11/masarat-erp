import { NextResponse } from 'next/server';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { statementLedger, exactAmount } from '@/lib/statement-ledger';
import { validateReportRange } from '@/lib/report-dates';

type Line = { code: string; nameAr: string; nameEn: string; amount: number };

export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);
    const params = new URL(request.url).searchParams;
    const from = params.get('from') ?? '', to = params.get('to') ?? '';
    const valid = validateReportRange(from, to);
    if (!valid.valid) return NextResponse.json({ error: valid.error }, { status: 400 });

    const { rows, exchangeRateEffect, mixedFinancingCount } = await statementLedger(agencyId, to, from, true);
    let cashAndBankChange = 0, netIncome = 0;
    const adjustments: { labelAr: string; labelEn: string; amount: number }[] = [];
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
        adjustments.push({ labelAr: 'التغير في ' + nameAr, labelEn: 'Change in ' + nameEn, amount });
      } else {
        unclassified.push(line);
      }
    }
    if (exchangeRateEffect) {
      adjustments.push({
        labelAr: 'استبعاد فروق إعادة تقييم النقدية', labelEn: 'Exclude cash revaluation gains and losses',
        amount: -exchangeRateEffect,
      });
    }
    const sum = (lines: { amount: number }[]) => exactAmount(lines.reduce((s, l) => s + l.amount, 0));
    const operatingTotal = exactAmount(exactAmount(netIncome) + sum(adjustments));
    const netCashChange = exactAmount(operatingTotal + sum(investing) + sum(financing));
    const difference = exactAmount(exactAmount(cashAndBankChange) - exactAmount(netCashChange + exchangeRateEffect));
    return NextResponse.json({
      period: { from, to },
      operating: { netIncome, adjustments, total: operatingTotal },
      investing: { lines: investing, total: sum(investing) },
      financing: { lines: financing, total: sum(financing) },
      netCashChange, exchangeRateEffect, cashAndBankChange, difference, unclassified, mixedFinancingCount,
      isReconciled: difference === 0 && unclassified.length === 0 && mixedFinancingCount === 0,
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'cash_flow_error', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
