export const REPORT_CATALOG = {
  overview: { ar: 'نظرة عامة', en: 'Overview', category: 'supporting', fileAr: 'نظرة-عامة', fileEn: 'overview' },
  trial: { ar: 'ميزان المراجعة', en: 'Trial Balance', category: 'supporting', fileAr: 'ميزان-المراجعة', fileEn: 'trial-balance' },
  pl: { ar: 'قائمة الدخل', en: 'Income Statement', category: 'statement', fileAr: 'قائمة-الدخل', fileEn: 'income-statement' },
  bs: { ar: 'قائمة المركز المالي', en: 'Statement of Financial Position', category: 'statement', fileAr: 'قائمة-المركز-المالي', fileEn: 'statement-of-financial-position' },
  cashflow: { ar: 'قائمة التدفقات النقدية', en: 'Statement of Cash Flows', category: 'statement', fileAr: 'قائمة-التدفقات-النقدية', fileEn: 'statement-of-cash-flows' },
  equity: { ar: 'حركة حقوق الملكية', en: 'Equity Movement', category: 'supporting', fileAr: 'حركة-حقوق-الملكية', fileEn: 'equity-movement' },
  ar: { ar: 'أعمار الذمم المدينة', en: 'Accounts Receivable Aging', category: 'supporting', fileAr: 'أعمار-الذمم-المدينة', fileEn: 'accounts-receivable-aging' },
  ap: { ar: 'أعمار الذمم الدائنة', en: 'Accounts Payable Aging', category: 'supporting', fileAr: 'أعمار-الذمم-الدائنة', fileEn: 'accounts-payable-aging' },
  profit: { ar: 'تحليل الربحية', en: 'Profitability Analysis', category: 'supporting', fileAr: 'تحليل-الربحية', fileEn: 'profitability-analysis' },
  'booking-profit': { ar: 'ربحية الحجوزات', en: 'Booking Profitability', category: 'supporting', fileAr: 'ربحية-الحجوزات', fileEn: 'booking-profitability' },
  'supplier-profit': { ar: 'الحجوزات وصافي مدفوعات الموردين', en: 'Bookings and Net Supplier Payments', category: 'supporting', fileAr: 'الحجوزات-وصافي-مدفوعات-الموردين', fileEn: 'bookings-and-net-supplier-payments' },
  vat: { ar: 'إقرار ضريبة القيمة المضافة', en: 'VAT Return', category: 'vat', fileAr: 'إقرار-ضريبة-القيمة-المضافة', fileEn: 'vat-return' },
} as const;
export type ReportId = keyof typeof REPORT_CATALOG;
export const REPORT_CATEGORY = {
  statement: { ar: 'قائمة مالية', en: 'Financial statement' },
  supporting: { ar: 'تقرير مساند', en: 'Supporting report' },
  vat: { ar: 'مسودة إقرار', en: 'Draft return' },
} as const;
export function reportTitle(id: ReportId, isAr: boolean) { return REPORT_CATALOG[id][isAr ? 'ar' : 'en']; }
export function reportFileName(id: ReportId, isAr: boolean, suffix: string) {
  return `${REPORT_CATALOG[id][isAr ? 'fileAr' : 'fileEn']}-${suffix}.csv`;
}

/** Group labels describe collections; a draft is a report status, not a category. */
export const REPORT_GROUP_LABEL = {
  statement: { ar: 'القوائم المالية', en: 'Financial statements' },
  supporting: { ar: 'التقارير المساندة', en: 'Supporting reports' },
  vat: { ar: 'الإقرارات الضريبية', en: 'Tax returns' },
} as const;
