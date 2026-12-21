import { sql } from 'drizzle-orm';
import type { Tx } from './db';
import { invoices } from './schema';
import { exactAmount } from './statement-ledger';

// One SQL snapshot for invoice totals and category splits. Classify the stored
// invoice items, never the current booking. Bad or incomplete allocations go
// to review at document level, so a partial set of lines cannot inflate sales.
export async function vatSales(db: Pick<Tx, 'execute'>, agencyId: string, from: string, to: string) {
  const result = await db.execute(sql`
    WITH docs AS (
      SELECT id, type, subtotal_halalas AS base, vat_halalas AS tax, total_halalas AS gross,
        CASE WHEN type = '381' THEN -1 ELSE 1 END AS sign,
        CASE WHEN jsonb_typeof(items) = 'array' THEN items ELSE '[]'::jsonb END AS items
      FROM ${invoices}
      WHERE agency_id = ${agencyId} AND issue_date BETWEEN ${from} AND ${to}
        AND status NOT IN ('cancelled', 'draft') AND type IN ('388', '381', '383')
    ), lines AS (
      SELECT d.id, item->>'vatCategory' AS category,
        CASE WHEN item->>'vatHalalas' ~ '^[0-9]{1,16}$' THEN (item->>'vatHalalas')::numeric END AS vat,
        CASE WHEN item->>'totalHalalas' ~ '^[0-9]{1,16}$' THEN (item->>'totalHalalas')::numeric END AS amount
      FROM docs d CROSS JOIN LATERAL jsonb_array_elements(d.items) AS item
    ), totals AS (
      SELECT id, sum(amount) AS gross, sum(vat) AS tax,
        bool_and(amount IS NOT NULL AND vat IS NOT NULL AND amount >= vat
          AND (category = 'S' OR (category IS NULL AND vat > 0)
            OR (category IN ('Z','E','O') AND vat = 0)) IS TRUE) AS valid,
        sum(amount - vat) FILTER (WHERE category = 'S' OR (category IS NULL AND vat > 0)) AS standard,
        sum(amount) FILTER (WHERE category = 'Z') AS zero,
        sum(amount) FILTER (WHERE category = 'E') AS exempt,
        sum(amount) FILTER (WHERE category = 'O') AS outside
      FROM lines GROUP BY id
    ), classified AS (
      SELECT d.type, d.sign, d.tax, d.base, t.standard, t.zero, t.exempt, t.outside,
        coalesce(t.valid AND t.gross = d.gross AND t.tax = d.tax AND d.base + d.tax = d.gross, false) AS ok
      FROM docs d LEFT JOIN totals t ON t.id = d.id
    )
    SELECT count(*) FILTER (WHERE sign = 1) AS sales_count,
      sum(base) FILTER (WHERE sign = 1) AS sales_base, sum(tax) FILTER (WHERE sign = 1) AS sales_vat,
      count(*) FILTER (WHERE sign = -1) AS credit_count,
      sum(base) FILTER (WHERE sign = -1) AS credit_base, sum(tax) FILTER (WHERE sign = -1) AS credit_vat,
      sum(sign * standard) FILTER (WHERE ok) AS standard, sum(sign * zero) FILTER (WHERE ok) AS zero,
      sum(sign * exempt) FILTER (WHERE ok) AS exempt, sum(sign * outside) FILTER (WHERE ok) AS outside,
      sum(sign * base) FILTER (WHERE NOT ok) AS unknown_base, count(*) FILTER (WHERE NOT ok) AS unknown_count
    FROM classified
  `);
  const row = result.rows[0] as Record<string, string | null>;
  const amount = (key: string) => exactAmount(row[key] ?? 0);
  return {
    salesCount: amount('sales_count'), outputVatBase: amount('sales_base'), outputVat: amount('sales_vat'),
    creditNoteCount: amount('credit_count'), creditNoteBase: amount('credit_base'), creditNoteVat: amount('credit_vat'),
    standardRatedSales: amount('standard'), zeroRatedSales: amount('zero'), exemptSales: amount('exempt'),
    outOfScopeSales: amount('outside'), unclassifiedSales: amount('unknown_base'), unclassifiedCount: amount('unknown_count'),
  };
}
