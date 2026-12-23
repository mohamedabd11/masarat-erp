/** Project payments/credits made outside a plan onto its original obligations. */
export function planSettlementGap(totalHalalas: number, invoiceDueHalalas: number,
  installments: { amountHalalas: number; status: string }[]) {
  return Math.max(0, Math.max(0,invoiceDueHalalas) + installments.filter(item => item.status === 'paid')
    .reduce((sum,item) => sum + item.amountHalalas,0) - totalHalalas);
}

export function planSettlement<T extends { id: string; installmentNumber: number; amountHalalas: number; status: string }>(
  totalHalalas: number, invoiceDueHalalas: number, installments: T[],
) {
  const paidInPlan = installments.filter(item => item.status === 'paid').reduce((sum,item) => sum + item.amountHalalas,0);
  let outside = Math.max(0, totalHalalas - Math.max(0,invoiceDueHalalas) - paidInPlan);
  return [...installments].sort((a,b) => a.installmentNumber - b.installmentNumber).map(item => {
    if (item.status === 'paid') return { ...item, collectibleHalalas: 0, externallySettledHalalas: 0 };
    const covered = Math.min(item.amountHalalas, outside);
    outside -= covered;
    return { ...item, collectibleHalalas: item.amountHalalas - covered, externallySettledHalalas: covered };
  });
}
