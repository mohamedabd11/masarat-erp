import { exactAmount } from './statement-ledger';
export function classifyFinancialLines<T extends {code:string;balance:number}>(lines:T[],catalogue:readonly string[],subtypes:ReadonlyMap<string,string|null>,fallback:string){
 const groups=new Map([...catalogue,fallback].map(key=>[key,[] as T[]]));
 for(const line of lines)(groups.get(subtypes.get(line.code)??'')??groups.get(fallback)!).push(line);
 return [...groups].map(([key,entries])=>({key,entries,total:exactAmount(entries.reduce((sum,line)=>sum+BigInt(line.balance),0n).toString())}));
}
export function financialIncomePresentation<T extends {code:string;balance:number}>(profit:{revenue:T[];expenses:T[];totalRevenue:number},subtypes:ReadonlyMap<string,string|null>){
 const revenueGroups=classifyFinancialLines(profit.revenue,['operating_revenue','other_revenue'],subtypes,'revenue_unclassified');
 const expenseGroups=classifyFinancialLines(profit.expenses,['cost_of_sales','operating_expense','other_expense'],subtypes,'expense_unclassified');
 const classificationPending=[...revenueGroups,...expenseGroups].some(group=>group.key.endsWith('_unclassified')&&group.entries.some(line=>line.balance!==0));
 return {revenueGroups,expenseGroups,classificationPending,grossProfit:classificationPending?null:exactAmount(revenueGroups[0]!.total-expenseGroups[0]!.total),
  operationalReferenceGrossProfit:exactAmount(profit.totalRevenue-(profit.expenses.find(row=>row.code==='5000')?.balance??0))};
}
