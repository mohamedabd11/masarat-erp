export interface DirectLineInput { descriptionAr: string; quantity: number; unitPrice: string; unitDiscount: string }
export function directLineErrors(line: DirectLineInput) {
  const price = Math.round(Number(line.unitPrice) * 100), discount = Math.round(Number(line.unitDiscount) * 100);
  return {
    description: !line.descriptionAr.trim(),
    quantity: !Number.isSafeInteger(line.quantity) || line.quantity <= 0,
    price: !line.unitPrice.trim() || !Number.isFinite(Number(line.unitPrice)) || !Number.isSafeInteger(price) || price < 0,
    discount: !Number.isFinite(Number(line.unitDiscount)) || !Number.isSafeInteger(discount) || discount < 0 || discount > price,
  };
}
