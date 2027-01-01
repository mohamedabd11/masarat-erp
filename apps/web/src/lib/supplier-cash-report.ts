export function supplierDifferencePercent(valueHalalas: number, differenceHalalas: number): number | null {
  return valueHalalas === 0 ? null : Math.round(differenceHalalas / valueHalalas * 10000) / 100;
}
