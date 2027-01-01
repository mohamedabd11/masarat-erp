import { BusinessError } from './api-auth';

// An extra client-only field would generate a new intent without changing the
// posting. Reject new requests instead of changing hashes of existing keys.
const fields = new Map<string, readonly string[]>([
  ['processPayment', ['bankAccountId', 'bookingId', 'invoiceId', 'amountHalalas', 'paymentMethod', 'reference', 'notes']],
  ['processRefund', ['bankAccountId', 'bookingId', 'originalInvoiceId', 'refundAmountHalalas',
    'cancellationFeeHalalas', 'reason', 'cancelledTotalHalalas', 'expectedCancelledHalalas']],
  ['createInvoice', ['bookingId']],
  ['directInvoice', ['expectedVat', 'buyerNameAr', 'buyerNameEn', 'buyerPhone', 'buyerVatNumber', 'buyerAddress',
    'customerId', 'lines', 'dueDate', 'notes']],
  ['supplierPayment', ['bankAccountId', 'payeeName', 'expenseCategory', 'amountHalalas', 'paymentMethod',
    'reference', 'notes', 'bookingId', 'bookingNumber', 'supplierId', 'foreignCurrency', 'foreignAmountMinor',
    'fxOriginalHalalas', 'vatAmountHalalas', 'supplierAdvanceAcknowledgedHalalas']],
]);

const lineFields = ['serviceType', 'descriptionAr', 'descriptionEn', 'quantity', 'unitPriceHalalas', 'unitDiscountHalalas'];

export function assertPostingFields(operation: string, body: object) {
  const allowed = fields.get(operation);
  if (!allowed) return;
  const invalid = Object.keys(body).some(key => key !== 'idempotencyKey' && !allowed.includes(key));
  const lines = operation === 'directInvoice' && 'lines' in body ? body.lines : undefined;
  if (invalid || (Array.isArray(lines) && lines.some(line =>
    !line || typeof line !== 'object' || Array.isArray(line) || Object.keys(line).some(key => !lineFields.includes(key))
  ))) {
    throw new BusinessError('توجد حقول غير مدعومة في الطلب المالي. راجع بيانات العملية قبل الإرسال.', 400);
  }
}
