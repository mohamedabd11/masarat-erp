// One snapshot per agency. No names, notes or buyer details leave the database.
// Balances are credit minus debit, in halalas. Preserve PostgreSQL bigint precision.
const codes = ['3201', '4100', '4000', '2000', '2200'];
const gross = row => BigInt(row.total_halalas);
const sum = (rows, amount) => rows.reduce((value, row) => value + amount(row), 0n);
const lineNet = l => BigInt(l.cr) - BigInt(l.dr);
const balance = (entries, code) => sum(entries, entry =>
  sum(entry.lines.filter(l => l.code === code), lineNet));
const indexBy = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row[key])) groups.set(row[key], []);
    groups.get(row[key]).push(row);
  }
  return groups;
};
const dateOK = v => /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;

// A cumulative proportional allocation is a comparison target, never a posting.
// Any difference, including a single halala, is reported for review.
function classify(inv, notes, entries, byId, bySource, today) {
  const reasons = new Set();
  const flag = reason => reasons.add(reason);
  const sale = byId.get(inv.journal_entry_id);
  const releases = (bySource.get(inv.id) ?? []).filter(e => e !== sale);
  const adjustments = notes.flatMap(n => bySource.get(n.id) ?? []);
  if (!sale) flag('missing_original');
  if (sale && (sale.source !== 'invoice' || sale.source_id !== inv.id)) flag('original_link');
  if (!inv.booking_ok) flag('booking_link');
  if (!dateOK(inv.deferred_until)) flag('invalid_deferral_date');
  if (gross(inv) !== BigInt(inv.subtotal_halalas) + BigInt(inv.vat_halalas)) flag('invoice_totals');
  const initial = sale ? balance([sale], '3201') : 0n;
  if (initial <= 0n) flag('no_deferred_credit');
  if (sale && balance([sale], '1120') !== -gross(inv)) flag('original_receivable');
  if (sale && balance([sale], '2200') !== BigInt(inv.vat_halalas)) flag('original_vat');
  const cancelled = BigInt(inv.cancelled_halalas);
  const total = gross(inv);
  const credited = sum(notes, gross);
  if (credited !== BigInt(inv.credited_halalas) || cancelled < credited ||
      cancelled > total || total <= 0n || (cancelled > 0n && !notes.length)) flag('adjustment_totals');
  for (const note of notes) {
    const linked = bySource.get(note.id) ?? [];
    if (linked.length !== 1 || linked[0].id !== note.journal_entry_id) flag('note_link');
    if (balance(linked, '2200') !== -BigInt(note.vat_halalas) ||
        gross(note) !== BigInt(note.subtotal_halalas) + BigInt(note.vat_halalas)) flag('note_tax_or_total');
  }
  for (const entry of entries) {
    const dr = sum(entry.lines, l => BigInt(l.dr));
    const cr = sum(entry.lines, l => BigInt(l.cr));
    if (!entry.lines.length || dr !== cr || dr !== BigInt(entry.debit) || cr !== BigInt(entry.credit) ||
        entry.lines.some(l => BigInt(l.dr) < 0n || BigInt(l.cr) < 0n)) flag('entry_totals');
  }
  if (releases.length > 1) flag('multiple_releases');
  const mark = inv.revenue_recognized_at;
  if (mark && !dateOK(mark)) flag('invalid_marker');
  if (!mark && releases.length) flag('missing_marker');
  if (mark && !releases.length && initial + balance(adjustments, '3201') !== 0n) flag('missing_release');
  for (const entry of releases) {
    const amount = -balance([entry], '3201');
    if (balance([entry], '4000') > 0n) flag('legacy_4000');
    if (entry.date !== mark || entry.date < inv.deferred_until) flag('release_date');
    if (entry.source !== 'invoice' || entry.lines.length !== 2 || amount <= 0n ||
        balance([entry], '4100') !== amount || amount !== BigInt(entry.debit)) flag('release_shape');
  }
  if (releases.length && balance(entries, '3201') !== 0n) flag('release_residual');
  const eligible = ['issued','partial','paid'].includes(inv.status);
  if (!mark && initial > 0n && !eligible && balance(entries, '3201') !== 0n) flag('excluded_with_balance');
  const measurable = sale && sale.source_id === inv.id && total > 0n && cancelled >= 0n && cancelled <= total;
  const remaining = code => {
    const original = balance([sale], code);
    return original - (original * cancelled + total / 2n) / total;
  };
  const accounts = {};
  for (const code of codes) {
    const actual = balance(entries, code);
    let expected = null;
    if (measurable) {
      if (code === '2200') expected = BigInt(inv.vat_halalas) - sum(notes, n => BigInt(n.vat_halalas));
      else if (code === '3201' && mark) expected = 0n;
      else if (code === '4100' && mark) expected = remaining('4100') + remaining('3201');
      else expected = remaining(code);
    }
    const difference = expected === null ? null : actual - expected;
    if (difference !== null && difference !== 0n) flag('difference_' + code);
    accounts[code] = { actual: String(actual), expected: expected?.toString() ?? null,
      difference: difference?.toString() ?? null };
  }
  const state = reasons.size ? 'review' : mark ? 'recognized' : cancelled === total ? 'offset'
    : inv.deferred_until <= today ? 'due' : 'future';
  return { agency: inv.agency_id, invoice: inv.id, status: inv.status, state,
    reasons: [...reasons].sort(), accounts };
}

export async function reconcile(pool, agency, today) {
  if (typeof agency !== 'string' || !agency.trim() || !dateOK(today)) throw new Error('Invalid scope or date');
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const { rows: [scope] } = await client.query(
      "SELECT set_config('app.current_agency_id', $1, true) agency, current_setting('transaction_read_only') ro",
      [agency]);
    if (scope.agency !== agency || scope.ro !== 'on') throw new Error('Read-only scope required');
    const { rows: docs } = await client.query(`
      SELECT i.id, i.agency_id, i.type, i.status, i.original_invoice_id, i.journal_entry_id,
             i.deferred_until, i.revenue_recognized_at, i.total_halalas, i.subtotal_halalas,
             i.vat_halalas, i.credited_halalas, i.cancelled_halalas,
             i.booking_id IS NULL OR b.id IS NOT NULL booking_ok
      FROM invoices i LEFT JOIN bookings b ON b.id=i.booking_id AND b.agency_id=i.agency_id
      WHERE i.agency_id=$1 AND (i.type IN ('380','388') OR (i.type='381' AND i.status<>'cancelled'))
      ORDER BY i.id`, [agency]);
    const { rows: entries } = await client.query(`
      SELECT e.id, e.source, e.source_id, e.date, e.total_debit_halalas AS debit, e.total_credit_halalas AS credit,
        coalesce(json_agg(json_build_object('code',l.account_code,'dr',l.debit_halalas::text,
          'cr',l.credit_halalas::text) ORDER BY l.id) FILTER (WHERE l.id IS NOT NULL),'[]') AS lines
      FROM journal_entries e LEFT JOIN journal_lines l ON l.entry_id=e.id AND l.agency_id=e.agency_id
      WHERE e.agency_id=$1 AND e.is_posted AND e.source IN ('invoice','receipt')
        AND EXISTS (SELECT 1 FROM invoices d WHERE d.agency_id=e.agency_id AND
          d.type IN ('380','388','381') AND (d.id=e.source_id OR d.journal_entry_id=e.id))
      GROUP BY e.id ORDER BY e.id`, [agency]);
    const byId = new Map(entries.map(e => [e.id, e]));
    const bySource = indexBy(entries, 'source_id');
    const notes = indexBy(docs.filter(d => d.type === '381'), 'original_invoice_id');
    const rows = [];
    for (const inv of docs) {
      if (inv.type === '381') continue;
      const credits = notes.get(inv.id) ?? [];
      const linked = [inv,...credits].flatMap(d => bySource.get(d.id) ?? []);
      if (inv.deferred_until === null && inv.revenue_recognized_at === null &&
          !linked.some(e => e.lines.some(l => l.code === '3201'))) continue;
      rows.push(classify(inv, credits, linked, byId, bySource, today));
    }
    return rows;
  } finally {
    try { await client.query('ROLLBACK'); } finally { client.release(); }
  }
}
