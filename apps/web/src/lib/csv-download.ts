export function serializeCSV(rows: (string | number)[][]): string {
  return rows
    .map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n');
}

export function downloadCSV(rows: (string | number)[][], filename: string) {
  const blob = new Blob(['\uFEFF' + serializeCSV(rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Browsers can dereference the Blob after dispatching the click.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
