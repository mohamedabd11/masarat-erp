import { and, eq, gte, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from './db';
import { chartOfAccounts, journalEntries, journalLines } from './schema';
import { exactAmount } from './statement-ledger';
import { DEFAULT_COA } from './default-coa';
import type { ReportPeriod } from './reports-dashboard-model';
export function suggestedClassification(code:string,type:string):string|null {
  const standard=DEFAULT_COA.find(a=>a.code===code&&a.type===type);
  if(!standard||code==='9001')return null;
  if(type==='asset')return 'current_asset';
  if(type==='liability')return code==='2500'?'non_current_liability':'current_liability';
  if(type==='equity')return 'equity';
  if(type==='revenue')return ['4420','4510','4900'].includes(code)?'other_revenue':'operating_revenue';
  return ['5510','5900','8399'].includes(code)?'other_expense':code==='5000'?'cost_of_sales':'operating_expense';
}
export async function readEquityReviewEntries(tx:Tx,agencyId:string,period:ReportPeriod){
  const entries=await tx.select({id:journalEntries.id,date:journalEntries.date,number:journalEntries.entryNumber,
    source:journalEntries.source,description:journalEntries.descriptionAr,code:journalLines.accountCode,
    debit:journalLines.debitHalalas,credit:journalLines.creditHalalas})
    .from(journalEntries).innerJoin(journalLines,and(eq(journalLines.entryId,journalEntries.id),eq(journalLines.agencyId,agencyId)))
    .innerJoin(chartOfAccounts,and(eq(chartOfAccounts.agencyId,agencyId),eq(chartOfAccounts.code,journalLines.accountCode)))
    .where(and(eq(journalEntries.agencyId,agencyId),eq(journalEntries.isPosted,true),ne(journalEntries.source,'closing'),gte(journalEntries.date,period.from),lte(journalEntries.date,period.to),eq(chartOfAccounts.type,'equity')))
    .orderBy(journalEntries.date,journalEntries.id,journalLines.id);
  return entries.map(row=>({...row,amount:exactAmount(row.credit-row.debit)}));
}
export type EquityReviewEntry=Awaited<ReturnType<typeof readEquityReviewEntries>>[number];

/** Supplemental non-cash journal disclosure. It does not add any amount to cash flows. */
export async function readFinancialNonCashEntries(tx:Tx,agencyId:string,period:ReportPeriod,classes?:Readonly<Record<string,string>>){
 const subtype=classes?sql`(${JSON.stringify(classes)}::jsonb ->> ${journalLines.accountCode})`:sql`${chartOfAccounts.subType}`;
 const rows=await tx.select({id:journalEntries.id,date:journalEntries.date,number:journalEntries.entryNumber,
  description:journalEntries.descriptionAr,amount:sql<string>`sum(${journalLines.debitHalalas})`})
 .from(journalEntries).innerJoin(journalLines,and(eq(journalLines.entryId,journalEntries.id),eq(journalLines.agencyId,agencyId)))
 .leftJoin(chartOfAccounts,and(eq(chartOfAccounts.agencyId,agencyId),eq(chartOfAccounts.code,journalLines.accountCode)))
 .where(and(eq(journalEntries.agencyId,agencyId),eq(journalEntries.isPosted,true),ne(journalEntries.source,'closing'),gte(journalEntries.date,period.from),lte(journalEntries.date,period.to)))
 .groupBy(journalEntries.id,journalEntries.date,journalEntries.entryNumber,journalEntries.descriptionAr)
 .having(sql`sum(${journalLines.debitHalalas}) = sum(${journalLines.creditHalalas}) AND sum(${journalLines.debitHalalas}) <> 0
  AND NOT bool_or(${journalLines.accountCode} IN ('1100','1110') AND (${journalLines.debitHalalas}<>0 OR ${journalLines.creditHalalas}<>0))
  AND bool_or(${chartOfAccounts.type} = 'equity' OR ${subtype} IN ('non_current_asset','non_current_liability') OR ${journalLines.accountCode} ~ '^(16|2[6-9])')`)
 .orderBy(journalEntries.date,journalEntries.id);
 return rows.map(r=>({...r,amount:exactAmount(r.amount)}));
}
