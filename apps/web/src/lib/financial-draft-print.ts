/** Paginate only the R02 print clone. Screen layout and financial values are untouched. */
export function paginateFinancialDraftPrint(sections:HTMLElement,offset:number,marginMm:number,isAr:boolean){
 const appendText=(cell:HTMLElement,text:string)=>{for(const token of text.split(/([A-Za-z0-9][A-Za-z0-9._:/@-]{0,23})/g)){if(/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,23}$/.test(token)){const bdi=sections.ownerDocument.createElement('bdi');bdi.dir='ltr';bdi.style.whiteSpace='nowrap';bdi.textContent=token;cell.append(bdi)}else cell.append(sections.ownerDocument.createTextNode(token))}};
 const tables=[...sections.querySelectorAll<HTMLTableElement>('table[data-r02-statement]')];if(!tables.length)return;
 const doc=sections.ownerDocument,mm=96/25.4,capacity=(279.4-12-marginMm)*mm-10;
 sections.style.width='186mm';
 const measured=tables.map(table=>{table.style.tableLayout='fixed';
 const count=table.tHead!.rows[0].cells.length,widths=count===4?[50,8,21,21]:count===3?[36,32,32]:[30,...Array(count-1).fill(70/(count-1))];
 const cols=doc.createElement('colgroup');for(const width of widths){const col=doc.createElement('col');col.style.width=width+'%';cols.append(col)}table.prepend(cols);
 for(const row of [...table.tBodies[0].rows])if(row.hasAttribute('data-r02-note')&&row.getBoundingClientRect().height>capacity/2){
  const chunks=[...row.cells].slice(1).map(cell=>{const text=[...cell.children].map(p=>p.textContent??'').join('\n');const parts:string[]=[];let part='';for(const token of text.split(/(\s+)/)){if(part.length+token.length>300&&part){parts.push(part);part=''}for(const char of token){part+=char;if(part.length>=300){parts.push(part);part=''}}}if(part)parts.push(part);return parts});
  for(let i=0;i<Math.max(...chunks.map(c=>c.length));i++){const copy=row.cloneNode(false) as HTMLTableRowElement;const title=row.cells[0].cloneNode(true) as HTMLTableCellElement;if(i){title.removeAttribute('id');title.textContent+=(isAr?' (تابع)':' (continued)')}copy.append(title);for(const [j,parts]of chunks.entries()){const cell=row.cells[j+1].cloneNode(false) as HTMLTableCellElement;cell.style.whiteSpace='pre-wrap';appendText(cell,parts[i]??'');copy.append(cell)}row.before(copy)}row.remove();
 }
 const header=table.tHead!;const heading=header.insertRow(0).insertCell();heading.colSpan=[...header.rows[1].cells].reduce((n,c)=>n+c.colSpan,0);heading.style.cssText='font-weight:700;padding:2mm 3mm;text-align:start;';heading.textContent=table.dataset.r02Statement!;const head=header.getBoundingClientRect().height;heading.textContent+=isAr?' (تابع)':' (continued)';const continuationHead=header.getBoundingClientRect().height;heading.textContent=table.dataset.r02Statement!;return {table,head,continuationHead,rows:[...table.tBodies[0].rows,...(table.tFoot?.rows??[])].map(row=>({row,height:row.getBoundingClientRect().height}))}});
 sections.style.removeProperty('width');const pages=[doc.createElement('section')];let page=pages[0],remaining=(279.4-24)*mm-offset-10;
 const next=()=>{page=doc.createElement('section');page.dataset.r02PageBreak='true';pages.push(page);remaining=capacity};
 for(const {table,head,continuationHead,rows} of measured){
  const bundle=(i:number)=>rows[i].height+(rows[i].row.hasAttribute('data-r02-keep-next')||rows[i+1]?.row.hasAttribute('data-r02-total')?(rows[i+1]?.height??0):0);
  const start=(continued:boolean)=>{const copy=table.cloneNode(false) as HTMLTableElement;copy.style.marginBottom='3mm';copy.style.tableLayout='fixed';
   const header=table.tHead!.cloneNode(true) as HTMLTableSectionElement;
   const heading=header.rows[0].cells[0];heading.textContent=table.dataset.r02Statement+(continued?(isAr?' (تابع)':' (continued)'):'');
   copy.append(table.querySelector('colgroup')!.cloneNode(true),header);page.append(copy);remaining-=continued?continuationHead:head;return copy.createTBody();};
  if(rows.length&&head+bundle(0)>remaining&&page.childElementCount)next();
  let body=start(false);
  for(const [i,{row,height}]of rows.entries()){
   if(i>0&&bundle(i)>remaining){next();body=start(true)}body.append(row);remaining-=height;
  }
 }
 sections.replaceChildren(...pages);
}
