'use client';

export interface PrintDocumentOptions {
  title: string;
  locale: string;
  agencyName?: string;
  subtitle?: string;
  useContentHeading?: boolean;
  includeAppendix?: boolean;
  landscape?: boolean;
  signal?: AbortSignal;
}

/** Copies only an explicitly selected document into its own print browsing context. */
export async function printDocument(element: HTMLElement, options: PrintDocumentOptions) {
  if (options.signal?.aborted) return;
  const frame = document.createElement('iframe');
  frame.title = options.title;
  frame.setAttribute('aria-hidden', 'true');
  frame.dataset.printDocument = 'true';
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '210mm', height: '297mm', border: '0' });
  document.body.append(frame);
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => { if (expiry) clearTimeout(expiry); options.signal?.removeEventListener('abort', cleanup); frame.remove(); };
  options.signal?.addEventListener('abort', cleanup, { once: true });
  try {
    const doc = frame.contentDocument!, win = frame.contentWindow!;
    doc.open(); doc.write('<!doctype html><html><head></head><body></body></html>'); doc.close();
    doc.title = options.title; doc.documentElement.lang = options.locale;
    doc.documentElement.dir = options.locale === 'ar' ? 'rtl' : 'ltr';
    doc.documentElement.dataset.theme = 'light';
    const styles: Promise<void>[] = [];
    for (const source of document.querySelectorAll('style,link[rel=stylesheet]')) {
      const copy = source.cloneNode(true) as HTMLStyleElement | HTMLLinkElement;
      if (copy instanceof HTMLLinkElement) styles.push(new Promise((resolve, reject) => {
        copy.onload = () => resolve(); copy.onerror = () => reject(Error('Print stylesheet unavailable'));
      }));
      doc.head.append(copy);
    }
    const sheet = doc.createElement('style');
    sheet.textContent = `@page { ${options.landscape ? 'size: landscape;' : ''} margin: 12mm; @bottom-center { content: counter(page) " / " counter(pages); font-size: 9pt; direction:ltr; unicode-bidi:isolate; } }
      html,body { background: white !important; color: #111 !important; margin:0; }
      body { font: 10pt Arial,Tahoma,sans-serif; } * { box-shadow:none!important; text-shadow:none!important; }
      [data-print-shell] { width:100%; border-collapse:collapse; } [data-print-shell]>thead {display:table-header-group;}
      [data-print-shell]>thead>tr>td {padding:0 0 5mm;} [data-print-shell]>tbody>tr>td {padding:0;} [data-print-shell]>tbody>tr {break-inside:auto;}
      [data-print-heading] {border-bottom:1px solid #555;padding-bottom:3mm;color:#111;}
      [data-print-heading] h1 {font-size:16pt;font-weight:bold;margin:2mm 0;}
      [data-print-content] {color:#111!important;} [data-print-content] * {color:inherit!important;background:transparent!important;}
      [data-print-content] table {width:100%;} thead {display:table-header-group;} tfoot {display:table-row-group;break-inside:avoid;} tr, [data-print-keep], h1,h2,h3 {break-inside:avoid;}
      [data-print-section-heading] {break-inside:avoid;break-after:avoid;} [data-print-section-heading]+div>div {break-inside:avoid;}
      h1,h2,h3 {break-after:avoid;} [data-print-content] .overflow-x-auto {overflow:visible!important;}
      [data-print-content] input,[data-print-content] button,[data-print-content] select,[data-print-content] textarea {display:none!important;}
      [data-print-content] a {text-decoration:none;color:inherit;} img {max-width:100%;}
      [data-print-content] .hidden.md\\:table-cell,[data-print-content] .hidden.lg\\:table-cell {display:table-cell!important;}
      [data-print-compact-report] > * + * { margin-top: 2mm !important; }
      [data-print-compact-report] > * { overflow: visible !important; }
      [data-print-compact-report] [data-print-section-heading] { padding: 1.5mm 2mm !important; }
      [data-print-compact-report] [data-print-section-heading] + div > div,
      [data-print-compact-report] > * > p { padding: 1mm 2mm !important; }
      [data-print-content] .tabular-nums {white-space:nowrap;} p,td {overflow-wrap:anywhere;} th {overflow-wrap:normal;word-break:normal;hyphens:none;}
      [data-print-content] .tabular-nums {direction:ltr;unicode-bidi:isolate;}
      [data-print-content] summary {list-style:none;}
      `;
    doc.head.append(sheet);
    const shell = doc.createElement('table'); shell.dataset.printShell = 'true';
    if (!options.useContentHeading) {
      const header = shell.createTHead().insertRow().insertCell();
      const heading = doc.createElement('header'); heading.dataset.printHeading = 'true';
      for (const [tag, text] of [['p', options.agencyName], ['h1', options.title], ['p', options.subtitle]] as const) {
        if (text) { const item = doc.createElement(tag); item.textContent = text; heading.append(item); }
      }
      header.append(heading);
    }
    const body = shell.createTBody().insertRow().insertCell(); body.dataset.printContent = 'true';
    const content = element.cloneNode(true) as HTMLElement;
    content.removeAttribute('hidden');
    content.querySelectorAll('script,iframe,form,label,button,input,select,textarea,nav,[data-document-controls],[data-print-redundant],.print\\:hidden').forEach(node => node.remove());
    if (options.includeAppendix) content.querySelectorAll<HTMLDetailsElement>('details[data-print-appendix]').forEach(node => { node.open = true; });
    else content.querySelectorAll('[data-print-appendix]').forEach(node => node.remove());
    body.append(content); doc.body.append(shell);
    await new Promise<void>((resolve, reject) => { const timer = setTimeout(() => reject(Error('Print stylesheet timeout')), 8000); Promise.all(styles).then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); }); });
    await new Promise<void>(resolve => { const timer = setTimeout(resolve, 3000); Promise.resolve(doc.fonts?.ready).then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); }); });
    await new Promise<void>(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
    if (options.signal?.aborted || !frame.isConnected) { cleanup(); return; }
    win.addEventListener('afterprint', cleanup, { once: true });
    expiry = setTimeout(cleanup, 120000);
    win.focus(); win.print();
  } catch (error) { cleanup(); throw error; }
}
