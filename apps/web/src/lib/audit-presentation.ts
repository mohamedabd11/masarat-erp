import { FEATURE_LABEL, type FeatureKey } from './plan-features';

export function auditEntryCountLabel(count: number, isAr: boolean): string {
  if (!isAr) return `${count} ${count === 1 ? 'entry' : 'entries'}`;
  switch (new Intl.PluralRules('ar').select(count)) {
    case 'zero': return 'لا سجلات';
    case 'one': return 'سجل واحد';
    case 'two': return 'سجلان';
    case 'few': return `${count} سجلات`;
    case 'many': return `${count} سجلًا`;
    default: return `${count} سجل`;
  }
}
export const ACTION_AR: Record<string, string> = {
  create:  'إنشاء',
  update:  'تعديل',
  delete:  'حذف',
  approve: 'موافقة',
  reject:  'رفض',
  reverse: 'عكس',
  export:  'تصدير',
  cancel:  'إلغاء',
  deactivate: 'تعطيل',
  activate: 'تفعيل',
  reissue: 'إصدار رابط جديد',
  refund: 'استرداد',
  reclassify: 'إعادة تصنيف',
  repay: 'سداد',
  defer: 'تأجيل',
  login: 'تسجيل دخول',
  invite: 'دعوة',
};

export const RESOURCE_AR: Record<string, string> = {
  invoice:          'فاتورة',
  booking:          'حجز',
  payment:          'دفعة',
  credit_note:      'إشعار دائن',
  receipt_voucher:  'سند قبض',
  supplier_payment: 'سند صرف',
  pnr:              'PNR',
  customer:         'عميل',
  employee:         'موظف',
  provider_credential: 'بيانات مزود',
  journal_entry:    'قيد يومي',
  payslip:          'كشف راتب',
  salary_advance:   'سلفة',
  attendance:       'حضور',
  employee_contract: 'عقد عمل',
  user: 'مستخدم',
  invitation: 'دعوة تفعيل',
  supplier: 'مورد',
  leave_request: 'طلب إجازة',
  service_type: 'نوع خدمة',
  booking_line: 'بند حجز',
  gds_provider: 'مزود حجوزات',
  bank_account: 'حساب بنكي',
  accounting_period: 'فترة محاسبية',
  exchange_rate: 'سعر صرف',
  fx_revaluation: 'إعادة تقييم عملة',
  debit_note: 'إشعار مدين',
  employee_termination: 'إنهاء خدمة',
  agency: 'بيانات الوكالة',
  eosb_accrual: 'مخصص نهاية الخدمة',
  quote: 'عرض سعر',
  group_trip: 'رحلة جماعية',
  journal_lines: 'بنود قيد',
  recurring_invoice: 'فاتورة دورية',
  invoice_revenue_recognition: 'إثبات إيراد فاتورة',
  zatca_profile: 'تأهيل ZATCA',
  zatca_submission: 'إرسال ZATCA',
};

const FIELD_LABELS: Record<string, [string, string]> = {
  targetUserId: ['معرّف المستخدم المستهدف', 'Target user ID'],
  targetUserNameAr: ['المستخدم المستهدف', 'Target user'],
  role: ['الدور', 'Role'],
  permissions: ['صلاحيات الأقسام', 'Section permissions'],
  nameAr: ['الاسم', 'Name'],
  nameEn: ['الاسم بالإنجليزية', 'Name in English'],
  descriptionAr: ['البيان', 'Description'],
  description: ['البيان', 'Description'],
  date: ['التاريخ', 'Date'],
  title: ['العنوان', 'Title'],
  reason: ['السبب', 'Reason'],
  cancellationReason: ['سبب الإلغاء', 'Cancellation reason'],
  status: ['الحالة', 'Status'],
  isActive: ['التفعيل', 'Active'],
  entryNumber: ['رقم القيد', 'Journal number'],
  reference: ['المرجع', 'Reference'],
  method: ['طريقة الدفع', 'Payment method'],
  originalInvoiceNumber: ['الفاتورة الأصلية', 'Original invoice'],
  invoiceNumber: ['رقم الفاتورة', 'Invoice number'],
  bookingNumber: ['رقم الحجز', 'Booking number'],
  voucherNumber: ['رقم السند', 'Voucher number'],
  quoteNumber: ['رقم العرض', 'Quote number'],
  amountHalalas: ['المبلغ (ريال)', 'Amount (SAR)'],
  totalHalalas: ['الإجمالي (ريال)', 'Total (SAR)'],
  netHalalas: ['الصافي (ريال)', 'Net (SAR)'],
  totalDebit: ['إجمالي المدين (ريال)', 'Total debit (SAR)'],
  lineCount: ['عدد البنود', 'Number of lines'],
  count: ['العدد', 'Count'],
  month: ['الشهر', 'Month'],
  environment: ['البيئة', 'Environment'],
  documentNumber: ['رقم المستند', 'Document number'],
  uuid: ['UUID', 'UUID'],
  stage: ['المرحلة', 'Stage'],
  result: ['النتيجة', 'Result'],
  upstreamStatus: ['حالة البوابة', 'Gateway status'],
};

const STATUS_AR: Record<string, string> = {
  draft: 'مسودة', paid: 'مدفوع', issued: 'صادر', partial: 'مسدد جزئيًا',
  cancelled: 'ملغى', reversed: 'معكوس', completed: 'مكتمل',
  confirmed: 'مؤكد', active: 'نشط', pending: 'قيد الانتظار', refunded: 'مسترد',
};

export function presentAuditDetails(raw: unknown, isAr: boolean): { label: string; value: string }[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const record = raw as Record<string, unknown>;
  return Object.entries(FIELD_LABELS).flatMap(([key, labels]) => {
    const value = record[key];
    if (key === 'permissions' && Object.hasOwn(record, key)) {
      let permissions: unknown = value;
      try { if (typeof value === 'string') permissions = JSON.parse(value); } catch { return []; }
      const text = permissions === null ? (isAr ? 'افتراضي الدور / جميع الأقسام للمدير' : 'Role default / all sections for admin')
        : Array.isArray(permissions) ? permissions.filter((x): x is FeatureKey => typeof x === 'string' && Object.hasOwn(FEATURE_LABEL, x)).map(x => FEATURE_LABEL[x][isAr ? 'ar' : 'en']).join('، ') || (isAr ? 'بلا صلاحيات أقسام' : 'No section permissions') : '';
      return text ? [{ label: labels[isAr ? 0 : 1], value: text }] : [];
    }
    if (typeof value !== 'boolean' && typeof value !== 'number' && typeof value !== 'string') return [];
    if (typeof value === 'string' && !value.trim()) return [];
    let display = String(value);
    if (typeof value === 'boolean') display = value ? (isAr ? 'نعم' : 'Yes') : (isAr ? 'لا' : 'No');
    if (typeof value === 'number' && (key.endsWith('Halalas') || key === 'totalDebit')) {
      display = (value / 100).toLocaleString(isAr ? 'ar-SA-u-nu-latn' : 'en-US', {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
    }
    if (isAr && key === 'role') display = ({ owner: 'مالك', admin: 'مدير', manager: 'مشرف', accountant: 'محاسب', agent: 'موظف حجوزات', staff: 'موظف', viewer: 'مشاهد' } as Record<string, string>)[display] ?? display;
    if (isAr && key === 'status') display = STATUS_AR[display] ?? 'غير مصنفة';
    return [{ label: labels[isAr ? 0 : 1], value: display.slice(0, 250) }];
  });
}
