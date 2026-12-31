// @vitest-environment happy-dom
import {it,expect} from 'vitest';
import {prepareBalanceSheetPrint} from '@/lib/balance-sheet-print';
it.each(['Liabilities','الالتزامات'])('projects %s into a repeatable section without changing the screen DOM',title=>{
 const source=document.createElement('div');source.innerHTML=`<div class="balance-sheet-print-section"><div><h3>${title}</h3><span>1,525.00</span></div><div><span>2000 · Supplier account</span><span>1,525.00</span></div><div><span>Contra</span><span>-12.34</span></div></div>`;
 const before=source.outerHTML,clone=source.cloneNode(true) as HTMLElement;prepareBalanceSheetPrint(clone);
 expect(source.outerHTML).toBe(before);expect(clone.querySelector('thead')?.textContent).toContain(title);expect(clone.querySelectorAll('tbody tr')).toHaveLength(2);expect(clone.textContent).toContain('-12.34');expect(clone.querySelectorAll('col')).toHaveLength(2);
});
it('preserves an empty section rather than fabricating rows',()=>{const clone=document.createElement('div');clone.innerHTML='<div class="balance-sheet-print-section"><div><h3>Equity</h3><span>0.00</span></div><p>No balances</p></div>';prepareBalanceSheetPrint(clone);expect(clone.querySelector('tbody td')?.getAttribute('colspan')).toBe('2');expect(clone.textContent).toContain('No balances');});
