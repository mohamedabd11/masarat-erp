'use client';
import { paginateFinancialDraftPrint } from './financial-draft-print';
import { paginateBalanceSheetPrint, prepareBalanceSheetPrint } from './balance-sheet-print';

export interface PrintDocumentOptions {
  title: string;
  locale: string;
  agencyName?: string;
  subtitle?: string;
  subtitleLines?: string[];
  centerHeading?: boolean;
  useContentHeading?: boolean;
  includeAppendix?: boolean;
  landscape?: boolean;
  signal?: AbortSignal;
}

/** CSS string literal, including safe HTML serialization of a style element. */
export function cssPrintText(value:string) {
  return '"'+value.replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/[\r\n\f\u2028\u2029]/g,'\\A ').replace(/</g,'\\3c ').replace(/>/g,'\\3e ')+'"';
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
      [data-margin-heading]>thead {display:table-row-group!important;}
      [data-print-heading] h1 {font-size:16pt;font-weight:bold;margin:2mm 0;}
      [data-centered-report-heading] p {margin:0;line-height:1.4;}
      [data-centered-report-heading] h1 {margin:1mm 0;line-height:1.3;}
      [data-print-content] {color:#111!important;} [data-print-content] * {color:inherit!important;background:transparent!important;}
      [data-print-content] table {width:100%;} [data-r02-statement] thead th {white-space:normal!important;overflow-wrap:normal!important;word-break:normal;} thead {display:table-header-group;} tfoot {display:table-row-group;break-inside:avoid;} tr, [data-print-keep], h1,h2,h3 {break-inside:avoid;}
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
      [data-balance-sheet-sections] > * + * {margin-top:0!important;}
      [data-balance-print-section] {width:100%;table-layout:fixed;border-collapse:collapse;margin:0 0 2mm;}
      [data-balance-print-section] th {padding:1.2mm 3mm;border-bottom:1px solid #555;}
      [data-balance-print-section] td {padding:1mm 3mm;border-bottom:1px solid #ddd;}
      [data-balance-print-section] [data-balance-print-total] td {font-weight:700;border-top:1px solid #555;}
      [data-balance-print-page-break], [data-r02-page-break] {break-before:page;}
      [data-print-content] .tabular-nums {white-space:nowrap;} p,td {overflow-wrap:anywhere;} th {overflow-wrap:normal;word-break:normal;hyphens:none;}
      [data-print-content] .tabular-nums {direction:ltr;unicode-bidi:isolate;}
      [data-print-content] summary {list-style:none;}
      [data-print-content] [data-trial-balance-table] {min-width:0!important;table-layout:fixed;}
      [data-print-content] [data-trial-balance-table] th, [data-print-content] [data-trial-balance-table] td {font-size:9pt!important;font-family:Arial,Tahoma,sans-serif!important;line-height:1.3!important;padding:1mm .3mm!important;}
      [data-print-content] [data-trial-balance-table] tbody td:nth-child(2) {padding-inline-start:var(--trial-indent,1mm)!important;}

      `;
    doc.head.append(sheet);
    const shell = doc.createElement('table'); shell.dataset.printShell = 'true';
    if (!options.useContentHeading) {
      const header = shell.createTHead().insertRow().insertCell();
      const heading = doc.createElement('header'); heading.dataset.printHeading = 'true';
      if (options.centerHeading) { heading.style.textAlign = 'center'; heading.dataset.centeredReportHeading = 'true'; shell.dataset.marginHeading = 'true'; heading.style.paddingBottom = '1.5mm'; header.style.paddingBottom = '2mm'; }
      for (const [tag, text] of [['p', options.agencyName], ['h1', options.title], ...((options.subtitleLines ?? [options.subtitle]).map(text => ['p', text] as const))] as const) {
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
    content.querySelectorAll<HTMLDetailsElement>('details[data-r02-warnings]').forEach(node => { node.open = true; });
    prepareBalanceSheetPrint(content);
    body.append(content); doc.body.append(shell);
    await new Promise<void>((resolve, reject) => { const timer = setTimeout(() => reject(Error('Print stylesheet timeout')), 8000); Promise.all(styles).then(() => { clearTimeout(timer); resolve(); }, error => { clearTimeout(timer); reject(error); }); });
    await new Promise<void>(resolve => { const timer = setTimeout(resolve, 3000); Promise.resolve(doc.fonts?.ready).then(() => { clearTimeout(timer); resolve(); }, () => { clearTimeout(timer); resolve(); }); });
    if (shell.dataset.marginHeading) {
      const identity=[options.agencyName,options.title,...(options.subtitleLines??[options.subtitle])].filter(Boolean).join('\n');
      const probe=doc.createElement('div');
      probe.style.cssText=`position:fixed;left:-10000px;top:0;width:${options.landscape?'255.4':'186'}mm;font:9.5pt/1.3 Arial,Tahoma,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;text-align:center;`;
      probe.textContent=identity;doc.body.append(probe);
      const marginMm=Math.ceil(probe.getBoundingClientRect().height*25.4/96+5);probe.remove();
      sheet.textContent+=`@page {margin-top:${marginMm}mm;@top-center {content:${cssPrintText(identity)};white-space:pre-wrap;overflow-wrap:anywhere;font:9.5pt/1.3 Arial,Tahoma,sans-serif;text-align:center;direction:${doc.documentElement.dir};}} @page:first {margin-top:12mm;@top-center {content:none;}}`;
      const draftSections=content.querySelector<HTMLElement>('[data-r02-print-sections]');
      if(draftSections&&!options.landscape){shell.style.width='186mm';paginateFinancialDraftPrint(draftSections,draftSections.getBoundingClientRect().top-shell.getBoundingClientRect().top,marginMm,options.locale==='ar');shell.style.removeProperty('width');}
      const balanceSections=content.querySelector<HTMLElement>('[data-balance-sheet-sections]');
      if(balanceSections&&!options.landscape){
        shell.style.width='186mm';
        const firstSectionOffset=balanceSections.getBoundingClientRect().top-shell.getBoundingClientRect().top;
        paginateBalanceSheetPrint(balanceSections,firstSectionOffset,marginMm,options.locale==='ar');
        shell.style.removeProperty('width');
      }
    }
    await new Promise<void>(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
    if (options.signal?.aborted || !frame.isConnected) { cleanup(); return; }
    win.addEventListener('afterprint', cleanup, { once: true });
    expiry = setTimeout(cleanup, 120000);
    win.focus(); win.print();
  } catch (error) { cleanup(); throw error; }
}
