/** Shared server-side checks for editable organization and service names. */
export function validateProfileFields(body: Record<string, unknown>): string | null {
  const fields: Record<string, [string, number]> = {
    nameAr: ['الاسم العربي', 200], nameEn: ['الاسم الإنجليزي', 200],
    addressAr: ['العنوان', 500], city: ['المدينة', 100], contactHours: ['ساعات التواصل', 200],
    notes: ['الملاحظات', 2000],
  };
  for (const [key, [label, max]] of Object.entries(fields)) {
    const value = body[key];
    if (value === undefined || value === null && key !== 'nameAr') continue;
    const controls = ['notes','addressAr'].includes(key) ? /[<>\x00-\x08\x0b\x0c\x0e-\x1f]/ : /[<>\x00-\x1f]/;
    if (typeof value !== 'string' || value.trim().length > max || controls.test(value)) return `${label} غير صالح أو يتجاوز ${max} حرفًا`;
    if (key === 'nameAr' && !/[\p{L}\p{N}]/u.test(value)) return 'الاسم مطلوب ويجب أن يحتوي على أحرف أو أرقام';
  }
  for (const key of ['email','contactEmail']) {
    const value = body[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) return 'البريد الإلكتروني غير صالح';
  }
  for (const key of ['phone','contactPhone']) {
    const value = body[key];
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || !/^\+?[\d ()-]+$/.test(value.trim()) || !/^\d{7,15}$/.test(value.replace(/\D/g,''))) return 'رقم الهاتف غير صالح';
  }
  if (body.crNumber != null && body.crNumber !== '' && (typeof body.crNumber !== 'string' || !/^\d{10}$/.test(body.crNumber.trim()))) return 'السجل التجاري يجب أن يتكون من 10 أرقام';
  if (body.vatNumber != null && body.vatNumber !== '' && (typeof body.vatNumber !== 'string' || !/^\d{15}$/.test(body.vatNumber.trim()))) return 'الرقم الضريبي يجب أن يتكون من 15 رقمًا';
  return null;
}

export function validateSupplierFields(body: Record<string, unknown>, create = false): string | null {
  if (create && typeof body.nameAr !== 'string') return 'اسم المورد مطلوب';
  const issue = validateProfileFields(body);
  if (issue) return issue;
  if (body.isActive !== undefined && typeof body.isActive !== 'boolean') return 'حالة المورد غير صالحة';
  if (body.type != null && (typeof body.type !== 'string' || body.type.length > 100 || /[<>\x00-\x1f]/.test(body.type))) return 'نوع المورد غير صالح';
  return null;
}

export function validateServiceFields(body: Record<string, unknown>, create = false): string | null {
  if (create && typeof body.nameAr !== 'string') return 'الاسم مطلوب';
  const issue = validateProfileFields(body);
  if (issue) return issue;
  if (body.nameEn !== undefined && (typeof body.nameEn !== 'string' || !body.nameEn.trim())) return 'الاسم الإنجليزي للخدمة غير صالح';
  for (const key of ['isTaxable','isActive']) {
    if (body[key] !== undefined && !(key === 'isTaxable' && body[key] === null) && typeof body[key] !== 'boolean') return 'حالة الخدمة غير صالحة';
  }
  if (body.revenueMode !== undefined && !['agent','principal'].includes(String(body.revenueMode))) return 'نمط الإيراد غير صالح';
  if (body.vatRate != null && (!Number.isInteger(body.vatRate) || Number(body.vatRate) < 0 || Number(body.vatRate) > 100)) return 'نسبة الضريبة غير صالحة';
  return null;
}
