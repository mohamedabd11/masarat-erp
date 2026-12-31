import { NextResponse } from 'next/server';
import { eq, sql } from 'drizzle-orm';
import { readForAgency } from '@/lib/db-context';
import { exactAmount } from '@/lib/statement-ledger';
import { vatSales } from '@/lib/vat-sales';
import { supplierPayments, agencies, journalLines, journalEntries } from '@/lib/schema';
import { ApiAuthError, BusinessError } from '@/lib/api-auth';
import { requireReportAccess } from '@/lib/report-access';
import { validateReportRange } from '@/lib/report-dates';
import { calculateVatControlMovements } from '@/lib/vat-control';

/**
 * VAT Return Report (إقرار ضريبة القيمة المضافة)
 * Covers standard tax period (monthly or quarterly).
 *
 * Output VAT  = VAT charged on sales invoices (type 388)
 * Input VAT   = VAT paid on purchases/expenses (supplier payments with VAT)
 * Net VAT due = Output VAT − Input VAT
 *
 * ZATCA compliance note: only VAT-registered agencies get this report.
 */
export async function GET(request: Request) {
  try {
    const { agencyId } = await requireReportAccess(request);

    const url  = new URL(request.url);
    const from = url.searchParams.get('from');
    const to   = url.searchParams.get('to');

    if (!from || !to) {
      return NextResponse.json({ error: 'from و to مطلوبان (YYYY-MM-DD)' }, { status: 400 });
    }
    const range = validateReportRange(from, to);
    if (!range.valid) {
      return NextResponse.json({ error: range.error }, { status: 400 });
    }

    return await readForAgency(agencyId, async tx => {
      // Verify agency is VAT-registered
      const [agency] = await tx.select().from(agencies).where(eq(agencies.id, agencyId));
      if (!agency?.isVatRegistered) {
        return NextResponse.json({
          error: 'الوكالة غير مسجلة في ضريبة القيمة المضافة',
          code: 'VAT_NOT_REGISTERED',
          vatRegistered: false,
        }, { status: 422 });
      }

      // ── Output VAT (sales) ────────────────────────────────────────────────────
      // Tax invoices (type=388) and debit notes (type=383) add VAT liability
      // Credit notes (type=381) reduce it
      const { salesCount, outputVatBase, outputVat, creditNoteCount, creditNoteBase, creditNoteVat,
        standardRatedSales, zeroRatedSales, exemptSales, outOfScopeSales, unclassifiedSales, unclassifiedCount,
      } = await vatSales(tx, agencyId, from, to);
      const netOutputVatBase = exactAmount(outputVatBase - creditNoteBase);
      const netOutputVat = exactAmount(outputVat - creditNoteVat);

      // Supplier vouchers represent disbursements, not a purchase invoice register.
      // Keep the original in its own period. The refund has its own date and sign.
      // Deduct only the 1230 movement of the corresponding posted journal.
      const purchases = await tx.execute(sql`
        WITH vouchers AS (
          SELECT p.id, p.journal_entry_id, CASE WHEN p.is_refund = 'true'
            THEN -p.amount_halalas ELSE p.amount_halalas END AS gross
          FROM ${supplierPayments} p
          WHERE p.agency_id = ${agencyId} AND p.date BETWEEN ${from} AND ${to}
            AND p.status IN ('completed', 'reversed')
        ), linked AS (
          SELECT v.id, v.gross, j.id AS posted,
            coalesce(sum(l.debit_halalas - l.credit_halalas), 0) AS tax
          FROM vouchers v
          LEFT JOIN ${journalEntries} j ON j.id = v.journal_entry_id AND j.agency_id = ${agencyId}
            AND j.is_posted AND j.source <> 'closing' AND j.date BETWEEN ${from} AND ${to}
          LEFT JOIN ${journalLines} l ON l.entry_id = j.id AND l.agency_id = j.agency_id AND l.account_code = '1230'
          GROUP BY v.id, v.gross, j.id
        )
        SELECT count(*) FILTER (WHERE posted IS NOT NULL) AS count,
          count(*) FILTER (WHERE posted IS NULL) AS unmatched,
          coalesce(sum(gross - tax) FILTER (WHERE posted IS NOT NULL), 0) AS net,
          coalesce(sum(tax), 0) AS tax
        FROM linked
      `);
      const purchase = purchases.rows[0] as Record<string, string>;
      const controls = await tx.execute(sql`
        SELECT coalesce(sum(l.debit_halalas) FILTER (WHERE l.account_code = '2200'), 0) AS od,
          coalesce(sum(l.credit_halalas) FILTER (WHERE l.account_code = '2200'), 0) AS oc,
          coalesce(sum(l.debit_halalas) FILTER (WHERE l.account_code = '1230'), 0) AS idr,
          coalesce(sum(l.credit_halalas) FILTER (WHERE l.account_code = '1230'), 0) AS ic
        FROM ${journalLines} l JOIN ${journalEntries} j ON j.id = l.entry_id AND j.agency_id = l.agency_id
        WHERE l.agency_id = ${agencyId} AND j.is_posted AND j.source <> 'closing'
          AND j.date BETWEEN ${from} AND ${to} AND l.account_code IN ('1230', '2200')
      `);
      const totals = controls.rows[0] as Record<string, string>;
      const control = calculateVatControlMovements({
        outputDebit: exactAmount(totals.od!), outputCredit: exactAmount(totals.oc!),
        inputDebit: exactAmount(totals.idr!), inputCredit: exactAmount(totals.ic!),
      });
      const outputVatGl = exactAmount(control.outputVat);
      const inputVat = exactAmount(control.inputVat);
      const linkedInputVat = exactAmount(purchase.tax!);

      // ── Summary ───────────────────────────────────────────────────────────────
      // Authoritative figures come from the GL; the invoice-derived breakdown above
      // is retained for display only.
      const netVatPayable = exactAmount(control.netVatPayable);
      const netVatDue     = netVatPayable;

      return NextResponse.json({
        period:       { from, to },
        vatRate:      agency.vatRate ?? 15,
        vatNumber:    agency.vatNumber ?? null,
        agencyNameAr: agency.nameAr,

        // Box 1: Standard-rated supplies
        sales: {
          count:       salesCount,
          netAmount:   outputVatBase,
          vatAmount:   outputVat,
          grossAmount: exactAmount(outputVatBase + outputVat),
        },

        // Box 2: Credit notes / returns
        creditNotes: {
          count:       creditNoteCount,
          netAmount:   creditNoteBase,
          vatAmount:   creditNoteVat,
        },

        // Box 3: Net sales after adjustments
        netSales: {
          netAmount: netOutputVatBase,
          vatAmount: netOutputVat,
        },

        // Box 4: Purchases (input VAT)
        purchases: {
          count:       exactAmount(purchase.count!),
          unmatchedCount: exactAmount(purchase.unmatched!),
          linkedInputVat,
          inputVatDifference: exactAmount(inputVat - linkedInputVat),
          netAmount:   exactAmount(purchase.net!),
          vatAmount:   inputVat,
        },

        // Box 5: Net VAT
        summary: {
          standardRatedSales,   // صافي المبيعات الخاضعة للنسبة الأساسية (15%)
          zeroRatedSales,       // المبيعات صفرية النسبة
          exemptSales,          // المبيعات المعفاة
          outOfScopeSales, unclassifiedSales, unclassifiedCount,
          outputVat:  outputVatGl,   // authoritative: net credit movement on GL 2200
          inputVat,
          netVatPayable,        // positive = payable to ZATCA; negative = refundable
          netVatDue,            // alias kept for backward compatibility
        },

        // Reconciliation: the GL is authoritative; a non-zero difference flags a
        // posting that the invoice-level view misses (e.g. a cancelled invoice whose
        // 2200 reversal stays in the ledger). Surface it, never silently diverge.
        reconciliation: {
          outputVatFromInvoices: netOutputVat,
          outputVatFromGl:       outputVatGl,
          difference:            exactAmount(outputVatGl - netOutputVat),
          reconciled:            outputVatGl === netOutputVat,
        },
      });
    });
  } catch (err) {
    if (err instanceof ApiAuthError || err instanceof BusinessError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(JSON.stringify({ event: 'vat_return_failed', error: (err as Error).message }));
    return NextResponse.json({ error: 'خطأ في الخادم' }, { status: 500 });
  }
}
