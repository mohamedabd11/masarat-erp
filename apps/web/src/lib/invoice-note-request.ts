import { BusinessError } from './api-auth';

// Validate the HTTP envelope before any idempotency claim or financial write.
// Keep nullable optional fields and the original request values for old keys.
export async function readInvoiceNoteRequest(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new BusinessError('جسم الطلب يجب أن يكون JSON صالحاً', 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BusinessError('بيانات الإشعار غير صالحة', 400);
  }
  const fields = body as Record<string, unknown>;
  for (const name of ['originalInvoiceId', 'customerId', 'buyerNameAr', 'notes']) {
    if (fields[name] != null && typeof fields[name] !== 'string') {
      throw new BusinessError('حقول معرّفات الإشعار واسم العميل والملاحظات يجب أن تكون نصوصاً', 400);
    }
  }
  return fields;
}
