/** Text-only document builder: values are never interpreted as HTML. */
export function makePrintTable(input: {
  fields?: [string, string][];
  columns: string[];
  rows: string[][];
  totals?: [string, string][];
  notes?: string[];
}) {
  const root = document.createElement('article');
  if (input.fields) {
    const list = document.createElement('dl');
    for (const [label, value] of input.fields) {
      const line = document.createElement('div'); line.style.marginBottom = '2mm';
      const term = document.createElement('dt'); term.textContent = label; term.style.fontWeight = 'bold';
      const detail = document.createElement('dd'); detail.textContent = value; line.append(term, detail); list.append(line);
    }
    root.append(list);
  }
  const table = document.createElement('table'); table.style.borderCollapse = 'collapse';
  const header = table.createTHead().insertRow();
  input.columns.forEach(value => { const th = document.createElement('th'); th.textContent = value; th.style.cssText = 'text-align:start;border-bottom:1px solid;padding:2mm'; header.append(th); });
  const body = table.createTBody();
  for (const row of input.rows) {
    const tr = body.insertRow();
    row.forEach(value => { const td = tr.insertCell(); td.textContent = value; td.style.cssText = 'border-bottom:1px solid #ccc;padding:2mm;white-space:pre-wrap'; });
  }
  root.append(table);
  if (input.totals) {
    const totals = document.createElement('dl'); totals.dataset.printKeep = 'true'; totals.style.cssText = 'margin:4mm 0;font-weight:bold';
    for (const [label, value] of input.totals) { const row = document.createElement('div'); row.style.cssText = 'display:flex;justify-content:space-between;gap:4mm';
      const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = label; dd.textContent = value; row.append(dt, dd); totals.append(row); }
    root.append(totals);
  }
  for (const note of input.notes ?? []) { if (!note) continue; const p = document.createElement('p'); p.textContent = note; p.style.cssText = 'margin-top:3mm;white-space:pre-wrap'; root.append(p); }
  return root;
}
