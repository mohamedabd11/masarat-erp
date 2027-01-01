// @vitest-environment happy-dom
import {it,expect} from 'vitest';
import {prepareBalanceSheetPrint} from '@/lib/balance-sheet-print';
it.each(['Liabilities','الالتزامات'])('projects %s into a repeatable section without changing the screen DOM',title=>{
 const source=document.createElement('div');source.innerHTML=`<div class="balance-sheet-print-section"><div><h3>${title}</h3><span>1,525.00</span></div><div><span>2000 · Supplier account</span><span>1,525.00</span></div><div><span>Contra</span><span>-12.34</span></div></div>`;
 const before=source.outerHTML,clone=source.cloneNode(true) as HTMLElement;prepareBalanceSheetPrint(clone);
 expect(source.outerHTML).toBe(before);expect(clone.querySelector('thead')?.textContent).toContain(title);expect(clone.querySelectorAll('tbody tr')).toHaveLength(2);expect(clone.textContent).toContain('-12.34');expect(clone.querySelectorAll('col')).toHaveLength(2);
});
it('preserves an empty section rather than fabricating rows',()=>{const clone=document.createElement('div');clone.innerHTML='<div class="balance-sheet-print-section"><div><h3>Equity</h3><span>0.00</span></div><p>No balances</p></div>';prepareBalanceSheetPrint(clone);expect(clone.querySelector('tbody td')?.getAttribute('colspan')).toBe('2');expect(clone.textContent).toContain('No balances');});

it.each(['rtl','ltr'])('places the final total in the same value column in %s',dir=>{
 const source=document.createElement('div');source.dir=dir;
 source.innerHTML='<div data-balance-sheet-sections><div class="balance-sheet-print-section"><div><h3>Equity</h3><span>-10,367.51</span></div><div><span>Capital</span><span>18,173.99</span></div></div><div data-balance-sheet-final-total><span>Total liabilities and equity</span><bdi dir="ltr">9,490.02</bdi></div></div>';
 const before=source.outerHTML,clone=source.cloneNode(true) as HTMLElement;prepareBalanceSheetPrint(clone);
 const row=clone.querySelector<HTMLTableRowElement>('tr[data-balance-print-total]')!;
 expect(row.cells.length).toBe(2);
 expect(row.cells[1]!.textContent).toBe('9,490.02');
 expect(row.cells[1]!.style.textAlign).toBe(clone.querySelector<HTMLTableRowElement>('tbody tr')!.cells[1]!.style.textAlign);
 expect(clone.querySelector('[data-balance-sheet-final-total]')).toBeNull();
 expect(source.outerHTML).toBe(before);
});
