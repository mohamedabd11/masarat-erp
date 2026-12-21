import { describe, it, expect } from 'vitest';
import { buildRefundDocument } from '@/lib/refund-document';
import type { ZatcaRecordItem } from '@/lib/zatca-einvoice';

function item(description: string, net: number, vat = 0, vatCategory: ZatcaRecordItem['vatCategory'] = 'O') {
  return {description,quantity:1,unitPriceHalalas:net,vatHalalas:vat,totalHalalas:net+vat,vatCategory};
}
function exercise(originalItems: ZatcaRecordItem[], parts: number[]) {
  const total = originalItems.reduce((s,l) => s+l.totalHalalas,0);
  const vat = originalItems.reduce((s,l) => s+l.vatHalalas,0);
  const history = {cancelled:0,reversed:new Map<string,number>()};
  const amounts = originalItems.map(()=>[0,0]);
  for (const value of parts) {
    const result=buildRefundDocument({history, originalItems,originalTotalHalalas:total,originalVatHalalas:vat,
      cancelledTotalHalalas:value,cancellationFeeHalalas:0,isEInvoice:true,vatRateBps:1500});
    expect(result.items!.reduce((s,l)=>s+l.totalHalalas,0)).toBe(value);
    for(const l of result.items!){
      const i=originalItems.findIndex(o=>o.description===l.description);
      expect(l.vatCategory).toBe(originalItems[i]!.vatCategory);
      amounts[i]![0]!+=l.unitPriceHalalas;
      amounts[i]![1]!+=l.vatHalalas;
    }
    history.cancelled+=value;
    history.reversed.set('2200',(history.reversed.get('2200')??0)+result.creditNoteVatHalalas);
  }
  expect(amounts).toEqual(originalItems.map(l=>[l.unitPriceHalalas,l.vatHalalas]));
}
describe('cumulative refund items',()=>{
  it('closes both equal lines after two half refunds',()=>exercise([item('a',101),item('b',101)],[101,101]));
  it('closes tied taxable lines and mixed categories down to the last halala',()=>{
    const lines=[item('a',100,15,'S'),item('b',100,15,'S'),item('z',51,0,'Z'),item('e',31,0,'E'),item('o',23)];
    for(const order of [lines,[...lines].reverse()]) exercise(order,Array(335).fill(1));
  });
});

describe('refund tax classes across discounts, fee retention and item order',()=>{
  for(const rate of [500,1500]) {
    it(`reconciles discounted prices and retained tax at ${rate} bps`,()=>{
      const lines=[item('s1',12000,rate*12/10,'S'),item('s2',8000,rate*8/10,'S'),
        item('z',5000,0,'Z'),item('e',3000,0,'E'),item('o',2000)];
      const originalVatHalalas=rate*2, originalTotalHalalas=30000+originalVatHalalas;
      for(let i=0;i<lines.length;i++){
        const originalItems=lines.slice(i).concat(lines.slice(0,i));
        const history={cancelled:0,reversed:new Map<string,number>()};
        const totals: Record<string,number>={S:0,E:0,Z:0,O:0};
        let vat=0,gross=0;
        for(const [part,fee] of [[7013,1000+rate/10],[8011,0],[originalTotalHalalas-15024,1000+rate/10]] as const) {
          const doc=buildRefundDocument({history,originalItems,originalTotalHalalas,originalVatHalalas,
            cancelledTotalHalalas:part,cancellationFeeHalalas:fee,isEInvoice:true,vatRateBps:rate});
          for(const row of doc.items!){
            const key=row.vatCategory!;
            totals[key]=totals[key]!+row.unitPriceHalalas;
            if(key!=='S') expect(row.vatHalalas).toBe(0);
            vat+=row.vatHalalas;
            gross+=row.totalHalalas;
          }
          history.cancelled+=part;
          history.reversed.set('2200',(history.reversed.get('2200')??0)+doc.cancelledOriginalVatHalalas);
        }
        expect(totals).toEqual({S:18000,E:3000,Z:5000,O:2000});
        expect(vat).toBe(originalVatHalalas-rate/5);
        expect(gross).toBe(28000+vat);
      }
    });
  }
  it('refuses legacy lines with tax on exempt services, missing mixed details or unsupported rates',()=>{
    const input={originalTotalHalalas:11500,originalVatHalalas:1500,cancelledTotalHalalas:1150,
      cancellationFeeHalalas:0,isEInvoice:true,vatRateBps:1500};
    expect(()=>buildRefundDocument({...input,originalItems:[item('old',10000,1500,'E')]})).toThrow();
    expect(()=>buildRefundDocument({...input,originalTotalHalalas:21500})).toThrow();
    expect(()=>buildRefundDocument({...input,originalItems:[item('old',10000,1500,'S')],vatRateBps:500})).toThrow();
  });
});
