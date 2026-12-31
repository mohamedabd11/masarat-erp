/** Print-only projection. The last section owns the final total so they can stay together. */
export function prepareBalanceSheetPrint(content:HTMLElement) {
  const doc=content.ownerDocument;
  for(const card of content.querySelectorAll<HTMLElement>('.balance-sheet-print-section')) {
    const heading=card.firstElementChild;
    if(!heading)continue;
    const title=heading.querySelector('h3'),amount=heading.querySelector('span');
    if(!title||!amount)continue;
    const table=doc.createElement('table');table.dataset.balancePrintSection=title.textContent||'';
    const cols=doc.createElement('colgroup');
    for(const width of ['72%','28%']){const col=doc.createElement('col');col.style.width=width;cols.append(col)}
    table.append(cols);
    const head=table.createTHead().insertRow();
    for(const [i,node] of [title,amount].entries()){
      const th=doc.createElement('th');th.scope='col';th.style.textAlign=i?'right':'start';th.append(node.cloneNode(true));head.append(th);
    }
    const body=table.createTBody();
    for(const line of [...card.children].slice(1)){
      const row=body.insertRow();
      if(line.children.length===2){
        for(const [i,node] of [...line.children].entries()){
          const cell=row.insertCell();if(i){cell.style.textAlign='right';cell.style.whiteSpace='nowrap'}cell.append(node.cloneNode(true));
        }
      }else{const cell=row.insertCell();cell.colSpan=2;cell.append(line.cloneNode(true))}
    }
    card.replaceWith(table);
  }
  const sections=content.querySelector<HTMLElement>('[data-balance-sheet-sections]');
  const tables=sections?.querySelectorAll<HTMLTableElement>('table[data-balance-print-section]');
  const total=sections?.querySelector<HTMLElement>('[data-balance-sheet-final-total]');
  const last=tables?.[tables.length-1];
  if(last&&total?.children.length===2){
    const row=last.tBodies[0].insertRow();
    row.dataset.balancePrintTotal='true';
    const [label,amount]=Array.from(total.children);
    row.insertCell().append(label);
    const value=row.insertCell();
    value.style.textAlign='right';
    value.style.whiteSpace='nowrap';
    value.append(amount);
    total.remove();
  }
}

/** Fit portrait A4 and Letter using the narrower width and shorter height. */
export function paginateBalanceSheetPrint(sections:HTMLElement, firstSectionOffset:number, laterMarginMm:number, isAr:boolean) {
  const tables=[...sections.querySelectorAll<HTMLTableElement>('table[data-balance-print-section]')];
  if(!tables.length)return;
  const mm=96/25.4;
  const firstCapacity=(279.4-24)*mm-firstSectionOffset-8;
  const laterCapacity=(279.4-12-laterMarginMm)*mm-8;
  sections.style.width='186mm';
  const measured=tables.map(table=>({
    table,
    headHeight:table.tHead!.getBoundingClientRect().height,
    rows:[...table.tBodies[0].rows].map(row=>({row,height:row.getBoundingClientRect().height})),
  }));
  sections.style.removeProperty('width');
  const doc=sections.ownerDocument;
  const pages=[doc.createElement('section')];
  let page=pages[0],remaining=firstCapacity;
  const nextPage=()=>{
    page=doc.createElement('section');
    page.dataset.balancePrintPageBreak='true';
    pages.push(page);
    remaining=laterCapacity;
  };
  for(const {table,headHeight,rows} of measured){
    const start=(continued:boolean)=>{
      const copy=table.cloneNode(false) as HTMLTableElement;
      copy.append(table.querySelector('colgroup')!.cloneNode(true));
      const head=table.tHead!.cloneNode(true) as HTMLTableSectionElement;
      if(continued){
        const [label,amount]=Array.from(head.rows[0].cells);
        label.textContent=table.dataset.balancePrintSection+(isAr?' (تابع)':' (continued)');
        label.colSpan=2;
        amount.remove();
      }
      copy.append(head);
      page.append(copy);
      remaining-=headHeight+2*mm;
      return copy.createTBody();
    };
    const bundle=(index:number)=>rows[index].height+(rows[index+1]?.row.hasAttribute('data-balance-print-total')?rows[index+1].height:0);
    if(rows.length&&headHeight+2*mm+bundle(0)>remaining&&page.childElementCount)nextPage();
    let body=start(false);
    for(const [index,{row,height}] of rows.entries()){
      if(index>0&&!row.hasAttribute('data-balance-print-total')&&bundle(index)>remaining){
        nextPage();
        body=start(true);
      }
      body.append(row);
      remaining-=height;
    }
  }
  sections.replaceChildren(...pages);
}
