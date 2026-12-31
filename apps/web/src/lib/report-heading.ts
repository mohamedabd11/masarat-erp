import { formatDate } from './utils';
import { reportTitle, type ReportId } from './report-catalog';

export type ReportHeadingPeriod = { kind: 'asOf'; asOf: string; from?: string } | { kind: 'range'; from: string; to: string };
export function reportAgencyName(names: { nameAr?: string | null; nameEn?: string | null } | null, isAr: boolean) {
  const preferred = isAr ? names?.nameAr : names?.nameEn;
  const fallback = isAr ? names?.nameEn : names?.nameAr;
  return preferred?.trim() || fallback?.trim() || '';
}
export function reportCurrencyLabel(isAr: boolean, currencies: string[] = ['SAR']) {
  const codes = [...new Set(currencies)];
  const value = codes.length === 1 && codes[0] === 'SAR' ? (isAr ? 'ريال سعودي' : 'Saudi riyal') : codes.join(' / ');
  return `${isAr ? 'العملة' : 'Currency'}: ${value}`;
}
export function reportHeading(id: ReportId, isAr: boolean, period?: ReportHeadingPeriod, currencies?: string[]) {
  const date = (value: string) => formatDate(value, isAr ? 'ar-SA' : 'en-SA');
  const lines: string[] = [];
  if (period?.kind === 'asOf') {
    lines.push(`${isAr ? 'كما في تاريخ' : 'As of'} ${date(period.asOf)}`);
    if (period.from) lines.push(`${isAr ? 'حركة الفترة من' : 'Period activity from'} ${date(period.from)} ${isAr ? 'إلى' : 'to'} ${date(period.asOf)}`);
  } else if (period) lines.push(`${isAr ? 'من' : 'From'} ${date(period.from)} ${isAr ? 'إلى' : 'to'} ${date(period.to)}`);
  lines.push(reportCurrencyLabel(isAr, currencies));
  return { title: reportTitle(id, isAr), lines };
}
