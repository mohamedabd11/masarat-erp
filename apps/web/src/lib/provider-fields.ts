export const AMADEUS_HOSTS = ['test.api.amadeus.com', 'api.amadeus.com'] as const;

type Field = 'clientId' | 'clientSecret' | 'hostname';
export function validateAmadeusFields(raw: unknown): Partial<Record<Field, string>> {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const issues: Partial<Record<Field, string>> = {};
  for (const [key, label] of [['clientId', 'معرّف العميل'], ['clientSecret', 'مفتاح العميل']] as const) {
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) issues[key] = `${label} مطلوب.`;
    else if (value.length > 512 || /\s/.test(value)) issues[key] = `${label} غير صالح. أدخله دون مسافات.`;
  }
  if (!AMADEUS_HOSTS.some(host => host === input.hostname)) issues.hostname = 'اختر بيئة Amadeus للاختبار أو الإنتاج.';
  return issues;
}
