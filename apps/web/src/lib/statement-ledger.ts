import { and, eq, gte, lte, ne, sql } from 'drizzle-orm';
import { readForAgency } from './db-context';
import type { Tx } from './db';
import { chartOfAccounts, journalEntries, journalLines } from './schema';
import { DEFAULT_COA, type CoaAccountType } from './default-coa';
import { BusinessError } from './api-auth';

const defaults = new Map(DEFAULT_COA.map(a => [a.code, a]));

function accountType(code: string, local?: string): CoaAccountType {
  if (local) return local as CoaAccountType;
  const standard = defaults.get(code);
  if (standard) return standard.type;
  if (code.startsWith('1')) return 'asset';
  if (code.startsWith('2')) return 'liability';
  if (code.startsWith('3')) return 'equity';
  if (code.startsWith('4')) return 'revenue';
  return 'expense';
}

export function exactAmount(value: number | string) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw new BusinessError('قيمة التقرير تتجاوز نطاق الدقة بالهللة', 422);
  return amount;
}

// Position reports include closing journals and carry pre-period activity
// forward. Cash flow uses only non-closing movements inside its date range.
export async function statementLedger(agencyId: string, asOf: string, from?: string | null, movementOnly = false) {
  return readForAgency(agencyId, tx => readStatementLedger(tx, agencyId, asOf, from, movementOnly));
}

export async function readStatementLedger(tx: Tx, agencyId: string, asOf: string, from?: string | null,
  movementOnly = false, includeClosingMovements = false, historical?: {
    includeChartOpening: boolean;
    classes: Readonly<Record<string, string>>;
  }) {
  const accounts = await tx.select().from(chartOfAccounts)
    .where(eq(chartOfAccounts.agencyId, agencyId)).orderBy(chartOfAccounts.code);
  const inPeriod = from ? gte(journalEntries.date, from) : sql`true`;
  // Exclude only complete, balanced non-cash journals confined to investing
  // and financing. Distinct cash receipts and payments can net to zero in
  // the period and must still be shown separately. Respect agency overrides.
  // Older installations used free-text subtypes. Preserve their established
  // code rules; only the explicit catalogue below overrides those rules.
  const subtype = historical ? sql`(${JSON.stringify(historical.classes)}::jsonb ->> l.account_code)` : sql`a.sub_type`;
  const noSubtype = sql`coalesce(${subtype}, '') not in
    ('current_asset','non_current_asset','current_liability','non_current_liability','equity')`;
  const investing = sql`(coalesce(a.type, 'asset') = 'asset' AND
    (coalesce(${subtype}, '') = 'non_current_asset' OR (${noSubtype} AND l.account_code LIKE '16%')))`;
  const financing = sql`((coalesce(a.type, 'liability') = 'liability' AND
      (coalesce(${subtype}, '') = 'non_current_liability' OR (${noSubtype} AND l.account_code ~ '^2[6-9]')))
    OR (coalesce(a.type, 'equity') = 'equity' AND
      (coalesce(${subtype}, '') = 'equity' OR (${noSubtype} AND l.account_code LIKE '31%'))))`;
  const cash = sql`(l.account_code IN ('1100','1110') AND coalesce(a.type, 'asset') = 'asset')`;
  const journals = sql`
    SELECT l.entry_id
    FROM ${journalLines} l
    JOIN ${journalEntries} e ON e.id = l.entry_id AND e.agency_id = l.agency_id
    LEFT JOIN ${chartOfAccounts} a ON a.agency_id = l.agency_id AND a.code = l.account_code
    WHERE l.agency_id = ${agencyId} AND e.is_posted AND e.source <> 'closing'
      AND e.date <= ${asOf} AND ${from ? sql`e.date >= ${from}` : sql`true`}
    GROUP BY l.entry_id`;
  const nonCash = movementOnly ? sql`${journalEntries.id} NOT IN (
    ${journals} HAVING sum(l.debit_halalas) = sum(l.credit_halalas)
      AND bool_and(${investing} OR ${financing})
  )` : undefined;
  // A balanced change in cash cannot establish whether a loan was paid to
  // the bank or directly to the vendor. Require evidence for mixed entries.
  const mixed = movementOnly ? await tx.execute(sql`
    SELECT count(*) AS n FROM (
      ${journals} HAVING bool_or(${investing}) AND bool_or(${financing}) AND bool_or(${cash})
    ) AS mixed
  `) : null;
  const movements = await tx.select({
    code: journalLines.accountCode,
    nameAr: sql<string | null>`max(${journalLines.accountNameAr})`,
    nameEn: sql<string | null>`max(${journalLines.accountNameEn})`,
    // Same snapshot, posting status, tenant and period as the cash-flow totals.
    fxEffect: movementOnly ? sql<string>`coalesce(sum(${journalLines.debitHalalas} - ${journalLines.creditHalalas})
      filter (where ${journalEntries.source} = 'fx_revaluation' and ${journalLines.accountCode} in ('1100','1110')), 0)`
      : sql<string>`'0'`,
    closingNetCredit: includeClosingMovements ? sql<string>`coalesce(sum(${journalLines.creditHalalas} - ${journalLines.debitHalalas})
      filter (where ${inPeriod} and ${journalEntries.source} = 'closing'), 0)` : sql<string>`'0'`,
    nonClosingActivity: includeClosingMovements ? sql<boolean>`coalesce(bool_or(${inPeriod} and ${journalEntries.source} <> 'closing'
      and (${journalLines.debitHalalas} <> 0 or ${journalLines.creditHalalas} <> 0)), false)` : sql<boolean>`false`,
    prior: sql<string>`coalesce(sum(${journalLines.debitHalalas} - ${journalLines.creditHalalas}) filter (where not (${inPeriod})), 0)`,
    debit: sql<string>`coalesce(sum(${journalLines.debitHalalas}) filter (where ${inPeriod}), 0)`,
    credit: sql<string>`coalesce(sum(${journalLines.creditHalalas}) filter (where ${inPeriod}), 0)`,
  }).from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.agencyId, agencyId), eq(journalEntries.agencyId, agencyId),
      eq(journalEntries.isPosted, true), lte(journalEntries.date, asOf),
      movementOnly ? ne(journalEntries.source, 'closing') : undefined,
      movementOnly ? inPeriod : undefined, nonCash))
    .groupBy(journalLines.accountCode);
  const chart = new Map(accounts.map(a => [a.code, a]));
  const periodClasses = historical ? new Map(Object.entries(historical.classes)) : null;
  const activity = new Map(movements.map(m => [m.code, m]));
  const codes = new Set([...chart.keys(), ...activity.keys()]);
  const rows = [...codes].sort().map(code => {
    const a = chart.get(code), m = activity.get(code);
    const type = accountType(code, a?.type);
    const isDebitNormal = type === 'asset' || type === 'expense';
    const initial = movementOnly || historical?.includeChartOpening === false ? 0 : exactAmount(a?.openingBalanceHalalas ?? 0);
    const opening = exactAmount((isDebitNormal ? initial : -initial) + exactAmount(m?.prior ?? 0));
    const openDebit = Math.max(opening, 0), openCredit = Math.max(-opening, 0);
    const periodDebit = exactAmount(m?.debit ?? 0), periodCredit = exactAmount(m?.credit ?? 0);
    const totalDebit = exactAmount(openDebit + periodDebit), totalCredit = exactAmount(openCredit + periodCredit);
    return {
      code, type, subType: periodClasses ? periodClasses.get(code) ?? null : a?.subType || null, level: a?.level ?? 1, isDebitNormal,
      nameAr: a?.nameAr ?? defaults.get(code)?.nameAr ?? m?.nameAr ?? code,
      nameEn: a?.nameEn ?? defaults.get(code)?.nameEn ?? m?.nameEn ?? null,
      openDebit, openCredit, periodDebit, periodCredit, totalDebit, totalCredit,
      ...(includeClosingMovements ? {
        closingNetCredit: exactAmount(m?.closingNetCredit ?? 0),
        nonClosingActivity: m?.nonClosingActivity ?? false,
      } : {}),
      balance: isDebitNormal ? totalDebit - totalCredit : totalCredit - totalDebit,
    };
  }).filter(r => r.totalDebit !== 0 || r.totalCredit !== 0);
  return {
    rows,
    mixedFinancingCount: mixed ? exactAmount(String(mixed.rows[0]?.n)) : 0,
    exchangeRateEffect: exactAmount(movements.reduce((total, m) => total + BigInt(m.fxEffect ?? 0), 0n).toString()),
    accounts: accounts.map(({ id, code, nameAr, nameEn, type, parentId, level, allowDirectEntry, isActive }) =>
      ({ id, code, nameAr, nameEn, type, parentId, level, allowDirectEntry, isActive })),
  };
}
