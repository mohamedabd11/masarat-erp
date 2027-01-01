import { z } from 'zod';
import { isStrictIsoDate } from './report-dates';

export const FINANCIAL_CLASSIFICATIONS = {
  asset: ['current_asset', 'non_current_asset'],
  liability: ['current_liability', 'non_current_liability'],
  revenue: ['operating_revenue', 'other_revenue'],
  expense: ['cost_of_sales', 'operating_expense', 'other_expense'],
  equity: ['equity'],
} as const;
export const EQUITY_MOVEMENTS = ['owner_contribution', 'distribution', 'reserve_transfer', 'other_equity', 'oci'] as const;
export const FINANCIAL_NOTES = [
  { id: '1', ar: 'أسس الإعداد والإطار والأهلية', en: 'Basis, framework and eligibility' },
  { id: '2', ar: 'الإيراد والأصيل والوكيل وتكلفة الخدمات', en: 'Revenue, principal/agent and service costs' },
  { id: '3', ar: 'النقد ومعادلاته وأموال العملاء والمعاملات غير النقدية', en: 'Cash scope, customer funds and non-cash transactions' },
  { id: '4', ar: 'الذمم والاستحقاق وتصنيف المتداول وغير المتداول', en: 'Receivables, maturity and current/non-current classification' },
  { id: '5', ar: 'حقوق الملكية ومعاملات الملاك والدخل الشامل الآخر', en: 'Equity, owner transactions and other comprehensive income' },
  { id: '6', ar: 'الزكاة والضريبة حسب الانطباق', en: 'Zakat and tax applicability' },
  { id: '7', ar: 'منافع الموظفين', en: 'Employee benefits' },
  { id: '8', ar: 'الاستمرارية والأطراف ذات العلاقة والأحداث اللاحقة', en: 'Going concern, related parties and subsequent events' },
] as const;
const text = z.string().trim().max(4000);
const evidence = text.min(1);
export const historicalBasisSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('posted_only'), ledgerReference: evidence, classificationReference: evidence, approvalReference: evidence }).strict(),
  z.object({ method: z.literal('dated_chart_opening'), effectiveOn: z.string().refine(isStrictIsoDate),
    ledgerReference: evidence, classificationReference: evidence, approvalReference: evidence }).strict(),
]);
export type HistoricalBasis = z.infer<typeof historicalBasisSchema>;
const transitionSchema = z.object({
  method: z.enum(['edition_change', 'first_time']), firstReportingFrom: z.string().refine(isStrictIsoDate),
  comparativeFrom: z.string().refine(isStrictIsoDate), endorsementReference: evidence,
  methodEvidence: evidence, comparisonTreatment: evidence, openContractReference: evidence, openContractTreatment: evidence, reviewReference: evidence,
}).strict().refine(value => value.comparativeFrom < value.firstReportingFrom, 'The comparative period precedes initial reporting');
const note = z.object({ status: z.enum(['draft', 'reviewed', 'not_applicable']), ar: text, en: text, reference: text }).strict()
  .refine(n => n.status === 'draft' || (!!(n.ar || n.en) && !!n.reference), 'A reviewed disclosure needs text and evidence');
export const financialReviewSchema = z.object({
  classes: z.record(z.string().min(1).max(30), z.enum(['current_asset', 'non_current_asset', 'current_liability', 'non_current_liability', 'operating_revenue', 'other_revenue', 'cost_of_sales', 'operating_expense', 'other_expense', 'equity'])),
  equityEntries: z.record(z.string().min(1).max(160), z.object({ kind: z.enum(EQUITY_MOVEMENTS), reference: text.min(1) }).strict()),
  framework: z.object({ edition: z.enum(['unconfirmed', '2015', '2025']), eligible: z.enum(['unconfirmed', 'yes', 'no']),
    earlyAdoption: z.boolean(), endorsementReference: text }).strict(),
  oci: z.enum(['unassessed', 'not_applicable', 'applicable']), ociReference: text,
  transition: transitionSchema.optional(),
  notes: z.object(Object.fromEntries(FINANCIAL_NOTES.map(n => [n.id, note])) as Record<typeof FINANCIAL_NOTES[number]['id'], typeof note>).strict(),
}).strict().refine(r => Object.keys(r.classes).length <= 500 && Object.keys(r.equityEntries).length <= 500, 'Review is too large')
 .refine(r => r.oci === 'unassessed' || !!r.ociReference, 'OCI assessment needs evidence')
 .refine(r => !Object.values(r.equityEntries).some(e => e.kind === 'oci') || r.oci === 'applicable', 'Assess OCI before classifying its transactions');
export type FinancialReview = z.infer<typeof financialReviewSchema>;
export interface FinancialReviewSnapshot {
  revision: number; updatedBy: string | null; updatedAt: string | null; review: FinancialReview;
  historical?: { revision: number; basis: HistoricalBasis; recordedAt: string; recordedBy: string; reason: string };
}
export function emptyFinancialReview(): FinancialReview {
  return { classes: {}, equityEntries: {}, framework: { edition: 'unconfirmed', eligible: 'unconfirmed', earlyAdoption: false, endorsementReference: '' },
    oci: 'unassessed', ociReference: '', notes: Object.fromEntries(FINANCIAL_NOTES.map(n => [n.id, { status: 'draft', ar: '', en: '', reference: '' }])) as FinancialReview['notes'] };
}
/** A period-aware suggestion, never an automatic assertion of local endorsement or eligibility. */
export function suggestedSmeEdition(from: string) { return from >= '2027-01-01' ? '2025' : '2015'; }
export function frameworkIssues(review: FinancialReview, from: string) {
  const f=review.framework, issues:string[]=[];
  if(f.eligible!=='yes')issues.push('eligibility');
  if(f.edition==='unconfirmed'||!f.endorsementReference)issues.push('edition_and_endorsement');
  if(f.edition==='2025'&&from<'2027-01-01'&&(!f.earlyAdoption||!f.endorsementReference))issues.push('early_adoption');
  if(f.edition==='2015'&&from>='2027-01-01')issues.push('edition_effective_date');
  if(review.oci==='unassessed')issues.push('oci');
  if(FINANCIAL_NOTES.some(n=>review.notes[n.id].status==='draft'))issues.push('disclosures');
  return issues;
}
