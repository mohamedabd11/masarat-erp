/** Print-only projection: repeat each section label when its rows span pages. */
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
}
