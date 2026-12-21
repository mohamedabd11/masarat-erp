// A receipt is accepted only on its original financial route. Never send a
// recovery token to a caller-supplied origin or persist it in browser storage.
const routes = new Set([
  '/api/invoices/create', '/api/invoices/create-direct', '/api/supplier-payments/create',
  '/api/payments/record', '/api/refunds/process',
]);

// Keep the observed generation and the decision only in this tab.
// A network retry of the same key must not refresh a rejected generation.
const unresolved = new Map<string, { generation: string; approved: boolean }>();

function approveIndependentPosting(): boolean {
  if (typeof window === 'undefined' || typeof window.prompt !== 'function') return false;
  const english = document.documentElement.lang.startsWith('en');
  const answer = window.prompt(english
    ? 'A matching transaction was already recorded. Cancel to check the previous document. Only type NEW to record another independent transaction.'
    : 'سُجّلت عملية مطابقة سابقًا. اختر إلغاء لمراجعة المستند السابق. لإنشاء عملية مستقلة إضافية فقط، اكتب كلمة جديدة');
  return answer?.trim() === (english ? 'NEW' : 'جديدة');
}

export async function deliveryFetch(path: string, options: RequestInit): Promise<Response> {
  if (options.method !== 'POST' || !routes.has(path)) return fetch(path, options);
  if (typeof options.body !== 'string') throw new Error('بيانات العملية غير صالحة');
  const request = JSON.parse(options.body);
  const key = request?.idempotencyKey;
  if (typeof key !== 'string' || !key.trim()) throw new Error('مفتاح العملية مطلوب');
  const attempt = path + ':' + key;
  const headers = new Headers(options.headers);
  headers.delete('X-Masarat-Repeat');
  headers.delete('X-Masarat-Generation');
  let decision = unresolved.get(attempt);
  if (!decision) {
    headers.set('X-Masarat-Delivery', 'prepare');
    // The envelope cannot be mistaken for a valid posting on older servers.
    const probe = await fetch(path, { ...options, headers: new Headers(headers), cache: 'no-store',
      body: JSON.stringify({ request }) });
    if (!probe.ok) return probe;
    const review = await probe.json();
    const observed: unknown = review?.generation;
    if (typeof observed !== 'string' || !/^[a-f0-9]{64}$/.test(observed) ||
        typeof review.requiresReview !== 'boolean') {
      throw new Error('تعذّر التحقق من سجل العملية. لم يُرسل الطلب المالي');
    }
    decision = unresolved.get(attempt);
    if (!decision) {
      if (review.requiresReview && !approveIndependentPosting()) {
        const english = typeof document !== 'undefined' && document.documentElement.lang.startsWith('en');
        throw new Error(english
          ? 'No new transaction was sent. Check the previous document.'
          : 'لم تُرسل عملية جديدة. راجع المستند السابق.');
      }
      decision = { generation: observed, approved: review.requiresReview };
      unresolved.set(attempt, decision);
    }
  }
  headers.set('X-Masarat-Delivery', 'v2');
  headers.set('X-Masarat-Generation', decision.generation);
  if (decision.approved) headers.set('X-Masarat-Repeat', decision.generation);
  const response = await fetch(path, { ...options, headers });
  // Successful keys are now durable. Validation failures can be corrected
  // before posting. Keep the original observation on ambiguity or conflict.
  if (response.ok || response.status === 400 || response.status === 422) unresolved.delete(attempt);
  return response;
}

export async function confirmDelivery(path: string, token: string | undefined, payload: unknown) {
  if (!routes.has(path) || !token || typeof window === 'undefined' || !payload || typeof payload !== 'object') return;
  const data = payload as Record<string, unknown>;
  const receipt = data.receipt;
  if (data.success !== true || typeof receipt !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(receipt)) return;
  const number = data.invoiceNumber ?? data.voucherNumber ?? data.receiptNumber ?? data.creditNoteNumber;
  const ref = typeof number === 'string' ? ' (' + number + ')' : '';
  const english = document.documentElement.lang.startsWith('en');
  if (data.recovered === true) {
    window.alert(english
      ? 'Recovered the previous document' + ref + '. No new transaction was posted. Review it before making another payment or invoice.'
      : 'استُعيد المستند السابق' + ref + '. لم تُسجّل عملية جديدة. راجعه قبل إجراء عملية أخرى.');
  }
  // Retry the receipt alone. A network failure may have happened after
  // commit. The server accepts a duplicate acknowledgement without effect.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(path, {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(4000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Masarat-Delivery': 'ack' },
        body: JSON.stringify({ receipt }),
      });
      if (response.ok) return;
      if (response.status < 500) break;
    } catch {
      // A failed confirmation must never cause a second financial submission.
    }
  }
  window.alert(english
    ? 'Document' + ref + ' is recorded. Delivery confirmation failed. Review this document before repeating the operation.'
    : 'المستند' + ref + ' مسجّل. تعذّر تأكيد استلامه. راجعه قبل تكرار العملية.');
}
