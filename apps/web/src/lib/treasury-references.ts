import { sql } from 'drizzle-orm';
import { db } from './db';
import { userHasFeature, type FeatureKey } from './user-permissions';

type Movement = { id: string; sourceType: string | null; sourceId: string | null; reference: string | null };
type ReferenceRow = { id: string; sourceId: string | null; kind: string; number: string | null; party: string | null; journalId: string | null; journalNumber: string | null };
export interface TreasuryReference { documentNumber: string | null; documentPath: string | null; party: string | null; journalPath: string | null; journalNumber: string | null; sourceKind: string; isReversal: boolean; referenceUnavailable: boolean }
const internalId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function treasuryReferences(agencyId: string, role: string, permissions: FeatureKey[] | null, movements: Movement[]) {
  const ids = [...new Set(movements.flatMap(row => [row.sourceId, row.reference]).filter((value): value is string => !!value))];
  const access = (feature: FeatureKey) => userHasFeature(role, permissions, feature);
  const result = new Map<string, TreasuryReference>();
  if (!ids.length) return result;
  // One batched read. Every arm is agency- and feature-scoped; no per-row lookups.
  const { rows } = await db.execute(sql`
    with wanted as (select value as id from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)), documents as (
      select p.id, p.id as "sourceId", 'payment' as kind, p.voucher_number as number, p.customer_name as party,
        p.journal_entry_id as "journalId" from payments p where p.agency_id=${agencyId} and ${access('payments')} and p.id in (select id from wanted)
      union all select r.id, r.id, 'receipt', r.voucher_number, r.customer_name, r.journal_entry_id
        from receipt_vouchers r where r.agency_id=${agencyId} and ${access('receipt_vouchers')} and r.id in (select id from wanted)
      union all select p.id, p.id, 'supplier_payment', p.voucher_number, coalesce(p.payee_name,p.supplier_name), p.journal_entry_id
        from supplier_payments p where p.agency_id=${agencyId} and ${access('supplier_payments')} and p.id in (select id from wanted)
      union all select c.id, c.id, 'cheque', c.cheque_number, coalesce(c.payer_name,c.payee_name), null
        from cheques c where c.agency_id=${agencyId} and ${access('cheques')} and c.id in (select id from wanted)
      union all select s.id, s.id, 'salary_payment', j.entry_number, e.name_ar, s.journal_entry_id
        from salary_payments s left join employees e on e.id=s.employee_id and e.agency_id=${agencyId}
        left join journal_entries j on j.id=s.journal_entry_id and j.agency_id=${agencyId}
        where s.agency_id=${agencyId} and ${access('employees') && access('accounting')} and s.id in (select id from wanted)
      union all select j.id, j.source_id, 'journal', j.entry_number, null, j.id
        from journal_entries j where j.agency_id=${agencyId} and ${access('accounting')}
          and (j.id in (select id from wanted) or j.source_id in (select id from wanted))
    ) select d.*, case when ${access('accounting')} then j.entry_number end as "journalNumber"
      from documents d left join journal_entries j on j.id=d."journalId" and j.agency_id=${agencyId}
  `);
  const documents = rows as ReferenceRow[];
  for (const row of movements) {
    const matches = documents.filter(item => item.id === row.sourceId || item.sourceId === row.sourceId);
    const originalDocument = documents.find(item => item.id === row.reference && item.kind !== 'journal');
    const chosen = matches.find(item => item.kind === row.sourceType) || matches.find(item => item.kind !== 'journal') || originalDocument || matches[0];
    // A returned cheque links to its commercial original and its own reversal journal.
    const movementJournal = matches.find(item => item.kind === 'journal' && item.id === row.sourceId) || matches.find(item => item.kind === 'journal');
    const journal = movementJournal || chosen;
    const raw = row.reference && !internalId.test(row.reference) ? row.reference : null;
    const routes: Record<string, string> = { payment: 'payments', receipt: 'payments', supplier_payment: 'supplier-payments', cheque: 'cheques' };
    const journalPath = journal?.journalId && access('accounting') ? `/accounting?journal=${encodeURIComponent(journal.journalId)}` : null;
    const documentPath = chosen && routes[chosen.kind] ? chosen.kind === 'cheque' ? `/cheques?q=${encodeURIComponent(chosen.number || '')}` : `/${routes[chosen.kind]}/${encodeURIComponent(chosen.id)}` : journalPath;
    result.set(row.id, { documentNumber: chosen?.number || raw, documentPath, party: chosen?.party || null,
      journalPath, journalNumber: journal?.journalNumber || null, sourceKind: chosen?.kind || row.sourceType || 'manual',
      isReversal: ['reversal', 'refund'].includes(row.sourceType || ''), referenceUnavailable: !chosen?.number && !raw });
  }
  return result;
}
