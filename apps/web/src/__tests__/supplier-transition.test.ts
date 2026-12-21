import { describe, expect, it } from 'vitest';
import { remainingCosts } from '@/lib/supplier-control';

const costs = [1000,3000,3000].map((totalCostHalalas,i) => ({ supplierId: String(i), totalCostHalalas }));
const values = (amount:number, base:number|null) => [...remainingCosts(costs,amount,base).values()];

describe('anchored supplier allocations', () => {
  it('keeps the historical split exactly at transition and exhausts all 6,997 remaining halalas once', () => {
    let before = values(3, null);
    expect(before).toEqual([999,2999,2999]);
    expect(values(3, 3)).toEqual(before);
    for (let n=4; n<=7000; n++) {
      const after = values(n,3);
      if (after.some((v,i) => v<0 || v>before[i]!) || after.reduce((a,b)=>a+b,0)!==7000-n) {
        throw new Error('Invalid supplier balance at '+n);
      }
      before=after;
    }
    expect(before).toEqual([0,0,0]);
  });
  it('distinguishes a zero anchor from legacy and aggregates repeated and unattributed costs', () => {
    expect(values(3,null)).not.toEqual(values(3,0));
    const rows=[{supplierId:null,totalCostHalalas:3000},
      {supplierId:'v',totalCostHalalas:1000},{supplierId:'v',totalCostHalalas:3000}];
    expect([...remainingCosts(rows,3500,0)]).toEqual([['v',2000]]);
    expect([...remainingCosts(rows.reverse(),3500,0)]).toEqual([['v',2000]]);
  });
  it('rejects invalid transition amounts instead of rewriting supplier history', () => {
    expect(()=>values(10,11)).toThrow();
    expect(()=>values(7001,0)).toThrow();
    expect(()=>values(1,-1)).toThrow();
  });
});
