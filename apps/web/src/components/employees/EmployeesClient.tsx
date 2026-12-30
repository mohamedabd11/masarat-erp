'use client';

import { MetricInfo } from '@/components/ui/ReportDisclosure';
import { useTreasuryAccount } from '@/components/banking/useTreasuryAccount';

import { useState, useEffect, useMemo } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import { onDataChange } from '@/lib/data-refresh';
import { downloadCSV } from '@/lib/csv-download';
import { todayIsoDate } from '@/lib/report-dates';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Spinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { Badge } from '@/components/ui/Badge';
import { formatCurrency } from '@/lib/utils';
import { COUNTRIES } from '@/lib/countries';
import { attendanceTimeInput, buildAttendanceMutation } from '@/lib/employee-lifecycle-ui';
import {
  grossPayrollTotal,
  payrollCompensationForMonth,
  totalPayrollDeductions,
  upsertEmployeePayment,
  type PayrollContractSnapshot,
} from '@/lib/payroll-ui';
import { AdvancesTab, ContractsTab, EndOfServiceTab } from './EmployeeLifecycleTabs';
import {
  UserCog, Plus, Search, Phone, Mail, X, Check,
  Banknote, CalendarDays, Building2, ChevronLeft, ChevronRight,
  ThumbsUp, ThumbsDown, CreditCard, Users,
  Clock, Pencil, UserCheck,
} from 'lucide-react';

// ─── Types ───────────────────────────────────────────────────────────────────

type EmployeeRole       = 'admin' | 'manager' | 'agent' | 'accountant' | 'support';
type EmployeeDepartment = string;
type LeaveType          = 'annual' | 'sick' | 'unpaid';
type LeaveStatus        = 'pending' | 'approved' | 'rejected';
type PaymentStatus      = 'paid' | 'unpaid' | 'partial';

interface Employee {
  id: string;
  nameAr: string;
  nameEn: string;
  role: EmployeeRole;
  departmentId: string;
  department: EmployeeDepartment;
  phone: string;
  email: string;
  nationalId: string;
  nationality: string;
  nationalityType: 'saudi' | 'expat';
  gosiScheme: 'legacy' | 'new' | 'expat' | 'exempt';
  gosiEnrollmentDate: string;
  sanedApplicable: boolean;
  joinDate: string;
  salaryHalalas: number; // monthly SAR in halalas (x100)
  isActive: boolean;
  terminatedAt?: number;
  terminationReason?: string;
  agencyId: string;
  createdAt: string;
}

interface ApiEmployee {
  id: string;
  agencyId: string;
  employeeNumber: string;
  nameAr: string;
  nameEn: string | null;
  departmentId: string | null;
  department: string | null;
  position: string | null;
  hireDate: string | null;
  endDate: string | null;
  salaryHalalas: number;
  phone: string | null;
  email: string | null;
  nationalId: string | null;
  nationalityType: 'saudi' | 'expat';
  gosiScheme: 'legacy' | 'new' | 'expat' | 'exempt';
  gosiEnrollmentDate: string | null;
  sanedApplicable: boolean;
  isActive: boolean;
  createdAt: string;
}

interface SalaryPayment {
  id: string;
  employeeId: string;
  employeeName: string;
  month: string; // 'YYYY-MM'
  baseSalary: number; // halalas
  recurringAllowances: number; // contract housing, transport, and other allowances
  bonus: number;      // halalas
  deductions: number; // halalas
  advanceDeduction: number;
  netSalary: number;  // halalas
  status: PaymentStatus;
  agencyId: string;
  paidAt?: number;
  paidHalalas?: number;
}

interface LeaveRequest {
  id: string;
  employeeId: string;
  employeeName: string;
  type: LeaveType;
  fromDate: string;
  toDate: string;
  reason: string;
  status: LeaveStatus;
  agencyId: string;
  createdAt: number;
}

interface Department {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string | null;
  isActive: boolean;
  agencyId: string;
}

// ─── Static label maps ────────────────────────────────────────────────────────

const ROLE_LABELS: Record<EmployeeRole, { ar: string; en: string; color: string }> = {
  admin:      { ar: 'مدير النظام',  en: 'Admin',         color: 'bg-purple-100 text-purple-700' },
  manager:    { ar: 'مدير',         en: 'Manager',        color: 'bg-brand-100 text-brand-700' },
  agent:      { ar: 'موظف حجز',    en: 'Booking Agent',  color: 'bg-sky-100 text-sky-700' },
  accountant: { ar: 'محاسب',        en: 'Accountant',     color: 'bg-emerald-100 text-emerald-700' },
  support:    { ar: 'دعم العملاء',  en: 'Support',        color: 'bg-amber-100 text-amber-700' },
};

const DEPT_LABELS: Record<string, { ar: string; en: string }> = {
  management:       { ar: 'الإدارة',        en: 'Management' },
  bookings:         { ar: 'الحجوزات',       en: 'Bookings' },
  accounting:       { ar: 'المحاسبة',       en: 'Accounting' },
  customer_service: { ar: 'خدمة العملاء',   en: 'Customer Service' },
  operations:       { ar: 'العمليات',       en: 'Operations' },
};

const LEAVE_TYPE_LABELS: Record<LeaveType, { ar: string; en: string }> = {
  annual: { ar: 'إجازة سنوية', en: 'Annual Leave' },
  sick:   { ar: 'إجازة مرضية', en: 'Sick Leave' },
  unpaid: { ar: 'إجازة بدون راتب', en: 'Unpaid Leave' },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function currentMonth(): string {
  return todayIsoDate().slice(0, 7);
}

function monthLabel(month: string, locale: string): string {
  const [y, m] = month.split('-');
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA' : 'en-US', {
    year: 'numeric',
    month: 'long',
  }).format(new Date(Number(y), Number(m) - 1, 1));
}

function salaryDisplayValue(halalas: number): string {
  return String(halalas / 100);
}

function salaryToHalalas(val: string): number {
  const n = parseFloat(val);
  if (isNaN(n) || n < 0) return 0;
  return Math.round(n * 100);
}

const EMPLOYEE_ROLES = new Set<EmployeeRole>(['admin', 'manager', 'agent', 'accountant', 'support']);
function normalizeEmployee(row: ApiEmployee): Employee {
  return {
    id: row.id,
    nameAr: row.nameAr,
    nameEn: row.nameEn ?? '',
    role: EMPLOYEE_ROLES.has(row.position as EmployeeRole) ? row.position as EmployeeRole : 'agent',
    departmentId: row.departmentId ?? '',
    department: row.department ?? 'operations',
    phone: row.phone ?? '',
    email: row.email ?? '',
    nationalId: row.nationalId ?? '',
    nationality: '',
    nationalityType: row.nationalityType ?? 'saudi',
    gosiScheme: row.gosiScheme ?? (row.nationalityType === 'expat' ? 'expat' : 'legacy'),
    gosiEnrollmentDate: row.gosiEnrollmentDate ?? '',
    sanedApplicable: row.sanedApplicable ?? row.nationalityType !== 'expat',
    joinDate: row.hireDate ?? '',
    salaryHalalas: row.salaryHalalas ?? 0,
    isActive: row.isActive,
    terminatedAt: row.endDate ? new Date(`${row.endDate}T00:00:00`).getTime() : undefined,
    agencyId: row.agencyId,
    createdAt: row.createdAt,
  };
}

async function fetchAllPages<T>(path: string, key: string): Promise<T[]> {
  const rows: T[] = [];
  let page = 1;
  let totalPages = 1;
  do {
    const separator = path.includes('?') ? '&' : '?';
    const data = await apiFetch<Record<string, unknown> & { pagination?: { totalPages?: number } }>(
      `${path}${separator}page=${page}&limit=200`,
    );
    const batch = data[key];
    if (!Array.isArray(batch)) throw new Error(`Invalid paginated response for ${key}`);
    rows.push(...batch as T[]);
    totalPages = Math.max(1, Number(data.pagination?.totalPages ?? 1));
    page += 1;
  } while (page <= totalPages);
  return rows;
}

async function fetchAllEmployees(recordId?: string): Promise<Employee[]> {
  const path = recordId ? `/api/employees?id=${encodeURIComponent(recordId)}` : '/api/employees';
  const rows = await fetchAllPages<ApiEmployee>(path, 'employees');
  return rows.map(normalizeEmployee);
}

// input class reuse
const inputCls =
  'w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 bg-white';
const labelCls = 'block text-xs font-medium text-slate-700 mb-1';

// ─── Main component ───────────────────────────────────────────────────────────

interface EmployeesClientProps { locale: string; recordId?: string }

type Tab = 'employees' | 'contracts' | 'salaries' | 'advances' | 'eosb' | 'leaves' | 'departments' | 'shifts' | 'attendance';

export function EmployeesClient({ locale, recordId }: EmployeesClientProps) {
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const agencyId = user?.agencyId ?? '';

  const [activeTab, setActiveTab] = useState<Tab>('employees');

  const tabs: { key: Tab; label: string; icon: React.ReactNode }[] = [
    { key: 'employees',   label: isAr ? 'الموظفون'  : 'Employees',   icon: <UserCog size={16} /> },
    { key: 'contracts',   label: isAr ? 'العقود'    : 'Contracts',   icon: <CreditCard size={16} /> },
    { key: 'salaries',    label: isAr ? 'الرواتب'   : 'Salaries',    icon: <Banknote size={16} /> },
    { key: 'advances',    label: isAr ? 'السلف'     : 'Advances',    icon: <Banknote size={16} /> },
    { key: 'eosb',        label: isAr ? 'نهاية الخدمة' : 'End of service', icon: <UserCheck size={16} /> },
    { key: 'leaves',      label: isAr ? 'الإجازات'  : 'Leave',        icon: <CalendarDays size={16} /> },
    { key: 'departments', label: isAr ? 'الأقسام'   : 'Departments',  icon: <Building2 size={16} /> },
    { key: 'shifts',      label: isAr ? 'الورديات'  : 'Shifts',       icon: <Clock size={16} /> },
    { key: 'attendance',  label: isAr ? 'الحضور'    : 'Attendance',   icon: <UserCheck size={16} /> },
  ];

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          {isAr ? 'إدارة الموارد البشرية' : 'HR Management'}
        </h1>
        <p className="text-slate-500 text-sm mt-0.5">
          {isAr ? 'الموظفون والعقود والرواتب والإجازات ودورة نهاية الخدمة' : 'Employees, contracts, payroll, leave, and end-of-service lifecycle'}
        </p>
      </div>

      {/* Tab bar */}
      <div className="flex gap-1 bg-slate-100 p-1 rounded-xl w-full sm:w-fit overflow-x-auto">
        {tabs.map(t => (
          <button
            key={t.key}
            onClick={() => setActiveTab(t.key)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
              activeTab === t.key
                ? 'bg-white text-brand-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      {recordId && <a href={`/${locale}/employees`} className="text-sm font-semibold text-brand-700">{isAr ? 'عرض جميع الموظفين' : 'Show all employees'}</a>}
      {activeTab === 'employees'   && <EmployeesTab   isAr={isAr} agencyId={agencyId} locale={locale} recordId={recordId} />}
      {activeTab === 'contracts'   && <ContractsTab   isAr={isAr} agencyId={agencyId} />}
      {activeTab === 'salaries'    && <SalariesTab    isAr={isAr} agencyId={agencyId} locale={locale} />}
      {activeTab === 'advances'    && <AdvancesTab    isAr={isAr} agencyId={agencyId} />}
      {activeTab === 'eosb'        && <EndOfServiceTab isAr={isAr} agencyId={agencyId} />}
      {activeTab === 'leaves'      && <LeavesTab      isAr={isAr} agencyId={agencyId} locale={locale} />}
      {activeTab === 'departments' && <DepartmentsTab isAr={isAr} agencyId={agencyId} locale={locale} />}
      {activeTab === 'shifts'      && <ShiftsTab      isAr={isAr} agencyId={agencyId} locale={locale} />}
      {activeTab === 'attendance'  && <AttendanceTab  isAr={isAr} agencyId={agencyId} locale={locale} />}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 1 – Employees
// ═══════════════════════════════════════════════════════════════════════════════

interface EmployeeFormState {
  nameAr: string; nameEn: string;
  role: EmployeeRole; departmentId: string;
  phone: string; email: string;
  nationalId: string; nationality: string;
  nationalityType: 'saudi' | 'expat';
  gosiScheme: 'legacy' | 'new' | 'exempt';
  gosiEnrollmentDate: string;
  sanedApplicable: boolean;
  joinDate: string; salary: string; // display value in SAR
}

const EMPTY_EMP_FORM: EmployeeFormState = {
  nameAr: '', nameEn: '', role: 'agent', departmentId: '',
  phone: '', email: '', nationalId: '', nationality: '',
  nationalityType: 'saudi', gosiScheme: 'legacy', gosiEnrollmentDate: '', sanedApplicable: true,
  joinDate: '', salary: '',
};

const NATIONALITY_TYPE_LABELS: Record<'saudi' | 'expat', { ar: string; en: string }> = {
  saudi: { ar: 'سعودي',  en: 'Saudi' },
  expat: { ar: 'وافد',   en: 'Expat' },
};

function EmployeesTab({ isAr, agencyId, locale, recordId }: { isAr: boolean; agencyId: string; locale: string; recordId?: string }) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [loading, setLoading]     = useState(true);
  const [search, setSearch]       = useState('');
  const [roleFilter, setRoleFilter] = useState<EmployeeRole | 'all'>('all');
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [showForm, setShowForm]   = useState(false);
  const [editEmp, setEditEmp]     = useState<Employee | null>(null);
  const [form, setForm]           = useState<EmployeeFormState>(EMPTY_EMP_FORM);
  const [saving, setSaving]       = useState(false);
  const [tick, setTick]           = useState(0);

  useEffect(() => {
    if (!agencyId) { setLoading(false); return; }
    setLoading(true);
    Promise.all([
      fetchAllEmployees(recordId),
      apiFetch<{ departments: Department[] }>('/api/departments'),
    ])
      .then(([data, departmentData]) => {
        const docs = data;
        docs.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        setEmployees(docs);
        setDepartments(departmentData.departments);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }, [agencyId, tick, recordId]);

  function openAdd() {
    setEditEmp(null);
    setForm({ ...EMPTY_EMP_FORM, departmentId: departments.find(d => d.isActive)?.id ?? '' });
    setShowForm(true);
  }

  function openEdit(emp: Employee) {
    setEditEmp(emp);
    setForm({
      nameAr: emp.nameAr, nameEn: emp.nameEn,
      role: emp.role, departmentId: emp.departmentId,
      phone: emp.phone ?? '', email: emp.email ?? '',
      nationalId: emp.nationalId ?? '', nationality: emp.nationality ?? '',
      nationalityType: emp.nationalityType ?? 'saudi',
      gosiScheme: emp.gosiScheme === 'new' || emp.gosiScheme === 'exempt' ? emp.gosiScheme : 'legacy',
      gosiEnrollmentDate: emp.gosiEnrollmentDate,
      sanedApplicable: emp.sanedApplicable,
      joinDate: emp.joinDate ?? '', salary: salaryDisplayValue(emp.salaryHalalas ?? 0),
    });
    setShowForm(true);
  }

  async function handleSave() {
    if (!form.nameAr || !agencyId) return;
    setSaving(true);
    try {
      const payload = {
        nameAr: form.nameAr, nameEn: form.nameEn,
        departmentId: form.departmentId || undefined,
        position: form.role,
        phone: form.phone, email: form.email,
        nationalId: form.nationalId,
        nationalityType: form.nationalityType,
        gosiScheme: form.nationalityType === 'expat' ? 'expat' : form.gosiScheme,
        gosiEnrollmentDate: form.gosiEnrollmentDate || form.joinDate,
        sanedApplicable: form.nationalityType === 'saudi' && form.sanedApplicable,
        hireDate: form.joinDate,
        salaryHalalas: salaryToHalalas(form.salary),
      };
      if (editEmp) {
        await apiFetch(`/api/employees/${editEmp.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      } else {
        await apiFetch('/api/employees', { method: 'POST', body: JSON.stringify(payload) });
      }
      setShowForm(false);
      setEditEmp(null);
      setForm(EMPTY_EMP_FORM);
      setTick(t => t + 1);
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(emp: Employee) {
    if (!window.confirm(isAr ? `تأكيد ${emp.isActive ? 'تعطيل' : 'تفعيل'} الموظف «${emp.nameAr}»؟` : `${emp.isActive ? 'Deactivate' : 'Activate'} employee “${emp.nameEn || emp.nameAr}”?`)) return;
    await apiFetch(`/api/employees/${emp.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: !emp.isActive }) });
    setTick(t => t + 1);
  }

  async function deleteEmployee(emp: Employee) {
    const confirmed = window.confirm(
      isAr
        ? `هل أنت متأكد من حذف "${emp.nameAr}" نهائياً؟ لا يمكن التراجع عن هذا الإجراء.`
        : `Are you sure you want to permanently delete "${emp.nameEn || emp.nameAr}"? This cannot be undone.`
    );
    if (!confirmed) return;
    await apiFetch(`/api/employees/${emp.id}`, { method: 'DELETE' });
    setTick(t => t + 1);
  }

  const filtered = employees.filter(e => {
    const name = isAr ? e.nameAr : (e.nameEn || e.nameAr);
    const matchSearch = !search
      || name.toLowerCase().includes(search.toLowerCase())
      || e.email?.toLowerCase().includes(search.toLowerCase())
      || e.phone?.includes(search);
    const matchRole = roleFilter === 'all' || e.role === roleFilter;
    const matchDept = deptFilter === 'all' || e.departmentId === deptFilter;
    return matchSearch && matchRole && matchDept;
  });

  const roles: (EmployeeRole | 'all')[] = ['all', 'admin', 'manager', 'agent', 'accountant', 'support'];
  const depts = departments.filter(d => d.isActive);

  const activeCount   = employees.filter(e => e.isActive).length;
  const inactiveCount = employees.length - activeCount;

  return (
    <div className="space-y-5">
      {/* Stats row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <Card className="text-center py-4">
          <p className="text-2xl font-bold text-slate-900">{employees.length}</p>
          <p className="text-xs text-slate-500 mt-0.5">{isAr ? 'إجمالي الموظفين' : 'Total Employees'}</p>
        </Card>
        <Card className="text-center py-4">
          <p className="text-2xl font-bold text-emerald-600">{activeCount}</p>
          <p className="text-xs text-slate-500 mt-0.5">{isAr ? 'نشطون' : 'Active'}</p>
        </Card>
        <Card className="text-center py-4">
          <p className="text-2xl font-bold text-slate-400">{inactiveCount}</p>
          <p className="text-xs text-slate-500 mt-0.5">{isAr ? 'الموظفون غير النشطون' : 'Inactive Employees'}</p>
        </Card>
        <Card className="text-center py-4">
          <p className="text-2xl font-bold text-brand-600">
            {employees.filter(e => e.role === 'manager').length}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">{isAr ? 'مديرون' : 'Managers'}</p>
        </Card>
      </div>

      {/* Add button */}
      <div className="flex justify-end">
        <Button onClick={openAdd} size="sm">
          <Plus size={15} />
          {isAr ? 'موظف جديد' : 'New Employee'}
        </Button>
      </div>

      {/* Form */}
      {showForm && (
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-slate-900">
              {editEmp
                ? (isAr ? 'تعديل بيانات الموظف' : 'Edit Employee')
                : (isAr ? 'إضافة موظف جديد' : 'Add New Employee')}
            </h2>
            <button onClick={() => { setShowForm(false); setEditEmp(null); setForm(EMPTY_EMP_FORM); }}
              className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>{isAr ? 'الاسم بالعربية *' : 'Name (Arabic) *'}</label>
              <input value={form.nameAr} onChange={e => setForm(p => ({ ...p, nameAr: e.target.value }))}
                className={inputCls} dir="rtl" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'الاسم بالإنجليزية' : 'Name (English)'}</label>
              <input value={form.nameEn} onChange={e => setForm(p => ({ ...p, nameEn: e.target.value }))}
                className={inputCls} dir="ltr" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'المنصب' : 'Role'}</label>
              <select value={form.role} onChange={e => setForm(p => ({ ...p, role: e.target.value as EmployeeRole }))}
                className={inputCls}>
                {(Object.keys(ROLE_LABELS) as EmployeeRole[]).filter(r => r !== 'admin').map(r => (
                  <option key={r} value={r}>{isAr ? ROLE_LABELS[r].ar : ROLE_LABELS[r].en}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'القسم' : 'Department'}</label>
              <select value={form.departmentId} onChange={e => setForm(p => ({ ...p, departmentId: e.target.value }))}
                className={inputCls}>
                <option value="">{isAr ? 'بدون قسم' : 'No department'}</option>
                {departments.filter(d => d.isActive || d.id === form.departmentId).map(d => (
                  <option key={d.id} value={d.id}>{isAr ? d.nameAr : (d.nameEn || d.nameAr)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'الهاتف' : 'Phone'}</label>
              <input value={form.phone} onChange={e => setForm(p => ({ ...p, phone: e.target.value }))}
                className={inputCls} dir="ltr" type="tel" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'البريد الإلكتروني' : 'Email'}</label>
              <input value={form.email} onChange={e => setForm(p => ({ ...p, email: e.target.value }))}
                className={inputCls} dir="ltr" type="email" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'رقم الهوية' : 'National ID'}</label>
              <input value={form.nationalId} onChange={e => setForm(p => ({ ...p, nationalId: e.target.value }))}
                className={inputCls} dir="ltr" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'الجنسية' : 'Nationality'}</label>
              <input value={form.nationality} onChange={e => setForm(p => ({ ...p, nationality: e.target.value }))}
                className={inputCls} list="emp-countries-datalist"
                placeholder={isAr ? 'اختر أو اكتب...' : 'Select or type...'} />
              <datalist id="emp-countries-datalist">
                {COUNTRIES.map(c => (
                  <option key={c.code} value={isAr ? c.ar : c.en} />
                ))}
              </datalist>
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'تصنيف التأمينات الاجتماعية (جوسي) *' : 'GOSI Classification *'}</label>
              <select value={form.nationalityType}
                onChange={e => setForm(p => ({ ...p, nationalityType: e.target.value as 'saudi' | 'expat' }))}
                className={inputCls}>
                {(Object.keys(NATIONALITY_TYPE_LABELS) as Array<'saudi' | 'expat'>).map(t => (
                  <option key={t} value={t}>{isAr ? NATIONALITY_TYPE_LABELS[t].ar : NATIONALITY_TYPE_LABELS[t].en}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-slate-400">
                {isAr
                  ? 'يحدد فرع التأمينات المطبق؛ الموظف الوافد يخضع للأخطار المهنية على صاحب العمل فقط.'
                  : 'Determines the applicable GOSI branch; expatriates carry employer occupational-risk only.'}
              </p>
            </div>
            {form.nationalityType === 'saudi' ? (
              <>
                <div>
                  <label className={labelCls}>{isAr ? 'نظام التأمينات' : 'GOSI scheme'}</label>
                  <select value={form.gosiScheme} onChange={e => setForm(p => ({ ...p, gosiScheme: e.target.value as EmployeeFormState['gosiScheme'] }))} className={inputCls}>
                    <option value="legacy">{isAr ? 'له مدة اشتراك قبل 3 يوليو 2024' : 'Prior coverage before 3 Jul 2024'}</option>
                    <option value="new">{isAr ? 'مشترك جديد دون مدة سابقة' : 'New entrant without prior coverage'}</option>
                    <option value="exempt">{isAr ? 'غير مشمول' : 'Exempt'}</option>
                  </select>
                </div>

                <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
                  <input type="checkbox" checked={form.sanedApplicable} onChange={e => setForm(p => ({ ...p, sanedApplicable: e.target.checked }))} />
                  {isAr ? 'الموظف مشمول باشتراك ساند' : 'Employee is covered by SANED'}
                </label>
              </>
            ) : null}
                <div>
                  <label className={labelCls}>{isAr ? 'تاريخ بدء التأمينات' : 'GOSI enrollment date'}</label>
                  <input value={form.gosiEnrollmentDate} onChange={e => setForm(p => ({ ...p, gosiEnrollmentDate: e.target.value }))} className={inputCls} type="date" dir="ltr" />
                </div>
            <div>
              <label className={labelCls}>{isAr ? 'تاريخ الالتحاق' : 'Join Date'}</label>
              <input value={form.joinDate} onChange={e => setForm(p => ({ ...p, joinDate: e.target.value }))}
                className={inputCls} type="date" dir="ltr" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'الراتب الشهري (ر.س.)' : 'Monthly Salary (SAR)'}</label>
              <input value={form.salary} onChange={e => setForm(p => ({ ...p, salary: e.target.value }))}
                className={inputCls} dir="ltr" type="number" min="0" placeholder="0.00" />
            </div>
          </div>
          <div className="flex gap-3 mt-4 justify-end">
            <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditEmp(null); setForm(EMPTY_EMP_FORM); }}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving || !form.nameAr}>
              {saving ? <Spinner size="sm" /> : <Check size={14} />}
              {isAr ? 'حفظ' : 'Save'}
            </Button>
          </div>
        </Card>
      )}

      {/* Filters */}
      <Card padding="sm">
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="flex-1 relative">
              <Search size={15} className="absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
              <input type="search" value={search} onChange={e => setSearch(e.target.value)}
                placeholder={isAr ? 'ابحث عن موظف...' : 'Search employee...'}
                className="w-full rounded-lg border border-slate-200 bg-white ps-9 pe-4 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500" />
            </div>
          </div>
          {/* Role filter */}
          <div className="flex gap-2 flex-wrap">
            {roles.map(r => (
              <button key={r} onClick={() => setRoleFilter(r)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                  roleFilter === r ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}>
                {r === 'all' ? (isAr ? 'كل المناصب' : 'All Roles') : (isAr ? ROLE_LABELS[r].ar : ROLE_LABELS[r].en)}
              </button>
            ))}
          </div>
          {/* Dept filter */}
          <div className="flex gap-2 flex-wrap">
            {depts.map(d => (
              <button key={d.id} onClick={() => setDeptFilter(d.id)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                  deptFilter === d.id ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}>
                {isAr ? d.nameAr : (d.nameEn || d.nameAr)}
              </button>
            ))}
            <button onClick={() => setDeptFilter('all')}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${deptFilter === 'all' ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {isAr ? 'كل الأقسام' : 'All Depts'}
            </button>
          </div>
        </div>
      </Card>

      {/* Table / Cards */}
      {loading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<UserCog size={48} />}
          title={isAr ? 'لا يوجد موظفون' : 'No employees yet'}
          description={isAr ? 'أضف أول موظف للبدء' : 'Add your first employee to get started'}
        />
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-surface-border shadow-sm">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  {[
                    isAr ? 'الموظف' : 'Employee',
                    isAr ? 'المنصب' : 'Role',
                    isAr ? 'القسم' : 'Department',
                    isAr ? 'الهاتف' : 'Phone',
                    isAr ? 'البريد' : 'Email',
                    isAr ? 'الراتب' : 'Salary',
                    isAr ? 'تاريخ الالتحاق' : 'Join Date',
                    isAr ? 'الحالة' : 'Status',
                    '',
                  ].map((h, i) => (
                    <th key={i} className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filtered.map(emp => {
                  const name     = isAr ? emp.nameAr : (emp.nameEn || emp.nameAr);
                  const roleInfo = ROLE_LABELS[emp.role] ?? ROLE_LABELS.agent;
                  const department = departments.find(d => d.id === emp.departmentId);
                  const deptInfo = department
                    ? { ar: department.nameAr, en: department.nameEn || department.nameAr }
                    : (DEPT_LABELS[emp.department] ?? { ar: emp.department, en: emp.department });
                  return (
                    <tr key={emp.id} className={`hover:bg-slate-50 transition-colors ${emp.isActive ? '' : 'opacity-60'}`}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-brand-100 flex items-center justify-center flex-shrink-0">
                            <span className="text-xs font-bold text-brand-700">{name.slice(0, 2)}</span>
                          </div>
                          <div>
                            <p className="font-medium text-slate-900">{name}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${roleInfo.color}`}>
                          {isAr ? roleInfo.ar : roleInfo.en}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {isAr ? deptInfo.ar : deptInfo.en}
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {emp.phone || '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-500 max-w-[180px] truncate">
                        {emp.email || '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-700 whitespace-nowrap font-medium">
                        {emp.salaryHalalas ? formatCurrency(emp.salaryHalalas, isAr ? 'ar-SA' : 'en-US') : '—'}
                      </td>
                      <td className="px-4 py-3 text-slate-500 whitespace-nowrap">
                        {emp.joinDate || (isAr ? 'تاريخ التعيين غير مسجل' : 'Hire date unrecorded')}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={emp.isActive ? 'success' : 'neutral'}>
                          {emp.isActive ? (isAr ? 'نشط' : 'Active') : (isAr ? 'معطل' : 'Inactive')}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button onClick={() => openEdit(emp)}
                            className="text-xs text-brand-600 hover:text-brand-800 font-medium">
                            {isAr ? 'تعديل' : 'Edit'}
                          </button>
                          <button onClick={() => toggleActive(emp)}
                            className="text-xs text-slate-500 hover:text-slate-700 font-medium">
                            {emp.isActive ? (isAr ? 'تعطيل' : 'Suspend') : (isAr ? 'تفعيل' : 'Activate')}
                          </button>
                          {!emp.isActive && (
                            <button onClick={() => deleteEmployee(emp)}
                              className="text-xs text-red-500 hover:text-red-700 font-medium">
                              {isAr ? 'حذف نهائي' : 'Delete'}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden grid grid-cols-1 sm:grid-cols-2 gap-4">
            {filtered.map(emp => {
              const name     = isAr ? emp.nameAr : (emp.nameEn || emp.nameAr);
              const roleInfo = ROLE_LABELS[emp.role] ?? ROLE_LABELS.agent;
              const department = departments.find(d => d.id === emp.departmentId);
              const deptInfo = department
                ? { ar: department.nameAr, en: department.nameEn || department.nameAr }
                : (DEPT_LABELS[emp.department] ?? { ar: emp.department, en: emp.department });
              return (
                <Card key={emp.id} className={`transition-opacity ${emp.isActive ? '' : 'opacity-60'}`}>
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-full bg-brand-100 flex items-center justify-center flex-shrink-0">
                      <span className="text-sm font-bold text-brand-700">{name.slice(0, 2)}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <p className="font-semibold text-slate-900 truncate">{name}</p>
                        <Badge variant={emp.isActive ? 'success' : 'neutral'} size="sm">
                          {emp.isActive ? (isAr ? 'نشط' : 'Active') : (isAr ? 'معطل' : 'Inactive')}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap gap-1 mb-2">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${roleInfo.color}`}>
                          {isAr ? roleInfo.ar : roleInfo.en}
                        </span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-600">
                          {isAr ? deptInfo.ar : deptInfo.en}
                        </span>
                      </div>
                      <div className="space-y-1 text-xs text-slate-500">
                        {emp.joinDate
                          ? <p>{isAr ? 'تاريخ التعيين ' : 'Hire date '}<bdi>{emp.joinDate}</bdi></p>
                          : <p>{isAr ? 'تاريخ التعيين غير مسجل' : 'Hire date unrecorded'}</p>}
                        {emp.phone && <div className="flex items-center gap-1.5"><Phone size={11} /><span>{emp.phone}</span></div>}
                        {emp.email && <div className="flex items-center gap-1.5"><Mail size={11} /><span className="truncate">{emp.email}</span></div>}
                        {emp.salaryHalalas ? <div className="flex items-center gap-1.5"><Banknote size={11} /><span>{formatCurrency(emp.salaryHalalas, isAr ? 'ar-SA' : 'en-US')}</span></div> : null}
                      </div>
                      <div className="flex gap-3 mt-3 pt-2 border-t border-slate-100">
                        <button onClick={() => openEdit(emp)} className="text-xs text-brand-600 hover:text-brand-800 font-medium">
                          {isAr ? 'تعديل' : 'Edit'}
                        </button>
                        <button onClick={() => toggleActive(emp)} className="text-xs text-slate-500 hover:text-slate-700 font-medium">
                          {emp.isActive ? (isAr ? 'تعطيل' : 'Deactivate') : (isAr ? 'تفعيل' : 'Activate')}
                        </button>
                      </div>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 2 – Salaries
// ═══════════════════════════════════════════════════════════════════════════════

function SalariesTab({ isAr, agencyId, locale }: { isAr: boolean; agencyId: string; locale: string }) {
  const treasury = useTreasuryAccount('bank_transfer', isAr);
  const [month, setMonth]           = useState(currentMonth());
  const [employees, setEmployees]   = useState<Employee[]>([]);
  const [contracts, setContracts]   = useState<PayrollContractSnapshot[]>([]);
  const [payments, setPayments]     = useState<SalaryPayment[]>([]);
  const [dueAdvances, setDueAdvances] = useState<Record<string, number>>({});
  const [loadError, setLoadError] = useState(false);
  const [paymentError, setPaymentError] = useState('');
  const [paymentSuccess, setPaymentSuccess] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => onDataChange('hr', () => setReload(value => value + 1)), []);
  const [loading, setLoading]       = useState(true);
  const [actionId, setActionId]     = useState<string | null>(null);
  const [showEditId, setShowEditId] = useState<string | null>(null);
  const [editBonus, setEditBonus]   = useState('');
  const [editDeduct, setEditDeduct] = useState('');
  const [drafts, setDrafts] = useState<Record<string, { bonus: number; deductions: number }>>({});
  const draftKey = (employeeId: string) => `${agencyId}:${month}:${employeeId}`;
  const [saving, setSaving]         = useState(false);
  const isFutureMonth               = month > currentMonth();

  // Load employees once
  useEffect(() => {
    if (!agencyId) return;
    fetchAllEmployees()
      .then(data => setEmployees(data))
      .catch(() => {});
  }, [agencyId]);

  // Load payslips and salary-payments for the selected month
  useEffect(() => {
    if (!agencyId) { setLoading(false); return; }
    let current = true;
    setLoading(true);
    setLoadError(false);
    Promise.all([
      apiFetch<{ payslips: Array<{ id: string; employeeId: string; baseSalaryHalalas: number; housingAllowanceHalalas: number; transportAllowanceHalalas: number; otherAllowancesHalalas: number; deductionsHalalas: number; advanceDeductionHalalas: number; gosiEmployeeHalalas: number; netHalalas: number }> }>(`/api/employees/payslips?month=${month}`),
      fetchAllPages<{ employeeId: string; month: string; amountHalalas: number }>(`/api/salary-payments?month=${month}`, 'salaryPayments'),
      apiFetch<{ contracts: PayrollContractSnapshot[] }>('/api/employees/contracts')
        .catch(() => ({ contracts: [] as PayrollContractSnapshot[] })),
      apiFetch<{ due: { employeeId: string; amountHalalas: number }[] }>(`/api/employees/advances?dueMonth=${month}`),
    ]).then(([psData, spData, contractData, advanceData]) => {
      if (!current) return;
      setContracts(contractData.contracts);
      setDueAdvances(Object.fromEntries(advanceData.due.map(row => [row.employeeId, row.amountHalalas])));
      const paidAmounts = new Map<string, number>();
      for (const row of spData) paidAmounts.set(row.employeeId, (paidAmounts.get(row.employeeId) || 0) + row.amountHalalas);
      setPayments(psData.payslips.map(ps => ({
          id:           ps.id,
          employeeId:   ps.employeeId,
          employeeName: ps.employeeId,
          month,
          baseSalary:   ps.baseSalaryHalalas,
          recurringAllowances: ps.housingAllowanceHalalas + ps.transportAllowanceHalalas + ps.otherAllowancesHalalas,
          bonus:        0,
          // Show GOSI + advance repayments alongside manual deductions so the
          // displayed Net reconciles with the server-computed net (which subtracts them).
          deductions:   ps.deductionsHalalas + (ps.gosiEmployeeHalalas ?? 0) + (ps.advanceDeductionHalalas ?? 0),
          advanceDeduction: ps.advanceDeductionHalalas ?? 0,
          netSalary:    ps.netHalalas,
          paidHalalas: paidAmounts.get(ps.employeeId) || 0,
          status: ((paidAmounts.get(ps.employeeId) || 0) >= ps.netHalalas && ps.netHalalas > 0 ? 'paid' : (paidAmounts.get(ps.employeeId) || 0) > 0 ? 'partial' : 'unpaid') as PaymentStatus,
          agencyId,
        })));
    }).catch(() => { if (current) setLoadError(true); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [agencyId, month, reload]);

  // Build one row per active employee, including a virtual row until a payslip is created.
  const rows = employees.filter(emp => emp.isActive || payments.some(pay => pay.employeeId === emp.id)).map(emp => {
    const pay = payments.find(p => p.employeeId === emp.id);
    if (pay) return { emp, pay };
    const compensation = payrollCompensationForMonth({
      employeeId: emp.id,
      employeeSalaryHalalas: emp.salaryHalalas ?? 0,
      month,
      contracts,
    });
    // Virtual unpaid row (not persisted yet).
    const advanceDeduction = dueAdvances[emp.id] ?? 0;
    const virtual: SalaryPayment = {
      id: '', employeeId: emp.id,
      employeeName: isAr ? emp.nameAr : (emp.nameEn || emp.nameAr),
      month, baseSalary: compensation.baseSalaryHalalas,
      recurringAllowances: compensation.recurringAllowancesHalalas,
      bonus: 0, deductions: 0, advanceDeduction,
      netSalary: compensation.baseSalaryHalalas + compensation.recurringAllowancesHalalas - advanceDeduction,
      status: 'unpaid', agencyId,
    };
    const draft = drafts[draftKey(emp.id)];
    if (draft) Object.assign(virtual, draft, {
      netSalary: virtual.baseSalary + virtual.recurringAllowances + draft.bonus - draft.deductions - advanceDeduction,
    });
    return { emp, pay: virtual };
  });

  async function markPaid(emp: Employee, pay: SalaryPayment) {
    const confirmation = pay.id
      ? (isAr ? `صرف صافي القسيمة المعتمدة ${formatCurrency(pay.netSalary, 'ar-SA')}؟` : `Pay the approved net salary ${formatCurrency(pay.netSalary, 'en-SA')}?`)
      : (isAr
        ? `اعتماد القسيمة وصرفها؟ المكافأة ${formatCurrency(pay.bonus ?? 0, 'ar-SA')}، الخصم اليدوي ${formatCurrency(pay.deductions, 'ar-SA')}، الصافي التقديري قبل التأمينات ${formatCurrency(pay.netSalary, 'ar-SA')}.`
        : `Approve and pay this payslip? Bonus ${formatCurrency(pay.bonus ?? 0, 'en-SA')}, manual deduction ${formatCurrency(pay.deductions, 'en-SA')}, estimated net before GOSI ${formatCurrency(pay.netSalary, 'en-SA')}.`);
    if (!window.confirm(confirmation + (!pay.id ? (isAr ? '\nالخصم اليدوي: مستحقات 2390؛ قسط السلفة: 1140؛ التأمينات: 2400. المسودة لا ترحّل قبل الاعتماد.' : '\nManual deductions: payable 2390; advances: 1140; GOSI: 2400. Drafts do not post before approval.') : ''))) return;
    setActionId(emp.id);
    setPaymentError('');
    setPaymentSuccess('');
    try {
      let netHalalas = pay.netSalary;
      let payslipId  = pay.id;

      // No payslip yet (virtual row) — create one first
      if (!payslipId) {
        const result = await apiFetch<{
          id: string;
          netHalalas: number;
          advanceDeduction: number;
          gosiEmployee: number;
          baseSalaryHalalas: number;
          recurringAllowancesHalalas: number;
          manualBonusHalalas: number;
        }>('/api/employees/payslips', {
          method: 'POST',
          body: JSON.stringify({
            employeeId:            emp.id,
            month,
            baseSalaryHalalas:     pay.baseSalary,
            otherAllowancesHalalas: pay.bonus,
            deductionsHalalas:     pay.deductions,
          }),
        });
        payslipId  = result.id;
        netHalalas = result.netHalalas;
        // Carry the SERVER-computed net (GOSI-deducted), not the stale virtual gross —
        // otherwise a retry after a failed disbursement would re-enter the existing-
        // payslip branch and pay out gross instead of net.
        setPayments(prev => upsertEmployeePayment(prev, {
          ...pay,
          id: payslipId!,
          baseSalary: result.baseSalaryHalalas,
          recurringAllowances: result.recurringAllowancesHalalas,
          bonus: result.manualBonusHalalas,
          deductions: totalPayrollDeductions({
            manualHalalas: pay.deductions,
            gosiEmployeeHalalas: result.gosiEmployee,
            advanceHalalas: result.advanceDeduction,
          }),
          advanceDeduction: result.advanceDeduction,
          netSalary: netHalalas,
          status: 'unpaid',
        }));
      }

      // Record the cash disbursement
      await apiFetch('/api/salary-payments', {
        method: 'POST',
        body: JSON.stringify({ employeeId: emp.id, month, amountHalalas: netHalalas, bankAccountId: treasury.bankAccountId }),
      });

      setPayments(prev => prev.map(p => p.employeeId === emp.id ? { ...p, status: 'paid' as PaymentStatus, paidHalalas: netHalalas, paidAt: Date.now() } : p));
      setPaymentSuccess(isAr ? 'تم ترحيل صرف الراتب.' : 'Salary payment posted.');
    } catch (err) {
      setPaymentError(err instanceof Error ? err.message : (isAr ? 'تعذّر صرف الراتب' : 'Could not post salary payment'));
    } finally {
      setActionId(null);
    }
  }

  function openEdit(emp: Employee, pay: SalaryPayment) {
    setShowEditId(emp.id);
    setEditBonus(salaryDisplayValue(pay.bonus));
    setEditDeduct(salaryDisplayValue(pay.deductions));
  }

  function saveDraft(emp: Employee, pay: SalaryPayment) {
    if (![editBonus, editDeduct].every(value => value.trim() === '' || /^\d+(?:\.\d{1,2})?$/.test(value.trim()))) {
      throw new Error(isAr ? 'أدخل مكافأة وخصمًا صالحين بحد أقصى منزلتين عشريتين' : 'Enter valid bonus and deduction amounts with up to two decimals');
    }
    const bonus = salaryToHalalas(editBonus), deductions = salaryToHalalas(editDeduct);
    const net = pay.baseSalary + pay.recurringAllowances + bonus - deductions - pay.advanceDeduction;
    if (![bonus, deductions, net].every(Number.isSafeInteger) || net < 0) {
      throw new Error(isAr ? 'الخصومات تتجاوز الاستحقاق أو المبلغ غير صالح' : 'Deductions exceed earnings or the amount is invalid');
    }
    setDrafts(previous => ({ ...previous, [draftKey(emp.id)]: { bonus, deductions } }));
    return { bonus, deductions };
  }

  function closeDraft(emp: Employee, pay: SalaryPayment) {
    try { saveDraft(emp, pay); setShowEditId(null); setPaymentError(''); }
    catch (err) { setPaymentError(err instanceof Error ? err.message : String(err)); }
  }

  async function saveAdjustments(emp: Employee, pay: SalaryPayment) {
    if (pay.id || saving || isFutureMonth) return;
    setSaving(true);
    setPaymentError('');
    try {
      const { bonus, deductions } = saveDraft(emp, pay);
      if (!window.confirm(isAr
        ? 'اعتماد قسيمة الراتب بهذه المكافأة والخصم؟ ستُحفظ القسيمة ويُرحّل استحقاقها، دون صرف نقدي.'
        : 'Approve this payslip with these adjustments? It will be saved and accrued, without a cash payment.')) return;
      await apiFetch('/api/employees/payslips', { method: 'POST', body: JSON.stringify({
        employeeId: emp.id, month, baseSalaryHalalas: pay.baseSalary,
        otherAllowancesHalalas: bonus, deductionsHalalas: deductions,
      }) });
      setShowEditId(null);
      setReload(value => value + 1);
    } catch (err) {
      setPaymentError(err instanceof Error ? err.message : (isAr ? 'تعذر اعتماد القسيمة' : 'Could not approve payslip'));
    } finally {
      setSaving(false);
    }
  }

  function prevMonth() {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 2, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  function nextMonth() {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }

  const totalGross   = grossPayrollTotal(rows.map(({ pay }) => ({
    baseSalaryHalalas: pay.baseSalary,
    recurringAllowancesHalalas: pay.recurringAllowances,
    bonusHalalas: pay.bonus ?? 0,
  })));
  const totalPaid = rows.reduce((sum, row) => sum + (row.pay.paidHalalas ?? (row.pay.status === 'paid' ? row.pay.netSalary : 0)), 0);
  const approvedNet = rows.filter(row => !!row.pay.id).reduce((sum, row) => sum + row.pay.netSalary, 0);
  const totalPending = rows.filter(row => !!row.pay.id).reduce((sum, row) => sum + Math.max(0, row.pay.netSalary - (row.pay.paidHalalas || 0)), 0);
  const estimatedNet = rows.filter(row => !row.pay.id).reduce((sum, row) => sum + row.pay.netSalary, 0);

  const fmt = (v: number) => formatCurrency(v, isAr ? 'ar-SA' : 'en-US');

  return (
    <div className="space-y-5">
      {treasury.field}
      {paymentError && <div role="alert" className="rounded-lg border border-red-200 p-3 text-sm text-red-700">
        <p>{paymentError}</p>
        <a className="mt-2 inline-block underline" href={`/${locale}/banking`}>{isAr ? 'عرض أرصدة الخزائن والتمويل' : 'View treasury balances and funding'}</a>
      </div>}
      {paymentSuccess && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{paymentSuccess}</p>}
      {/* Month selector */}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" aria-label={isAr ? 'الشهر السابق' : 'Previous month'} onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500">
          <ChevronRight size={18} />
        </button>
        <span className="text-base font-semibold text-slate-800 min-w-[140px] text-center">
          {monthLabel(month, locale)}
        </span>
        <button type="button" aria-label={isAr ? 'الشهر التالي' : 'Next month'} onClick={nextMonth} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500">
          <ChevronLeft size={18} />
        </button>
        <Button size="sm" variant="outline" disabled={loading || loadError} onClick={() => downloadCSV([
          [isAr ? 'الشهر' : 'Month', isAr ? 'الموظف' : 'Employee', isAr ? 'الأساسي' : 'Base', isAr ? 'البدلات والمكافآت' : 'Allowances and bonus', isAr ? 'الخصومات' : 'Deductions', isAr ? 'الصافي' : 'Net', isAr ? 'القسيمة' : 'Payslip', isAr ? 'السداد' : 'Payment'],
          ...rows.map(({emp,pay}) => [month, isAr ? emp.nameAr : emp.nameEn || emp.nameAr, pay.baseSalary / 100,
            (pay.recurringAllowances + pay.bonus) / 100, (pay.deductions + (pay.id ? 0 : pay.advanceDeduction)) / 100,
            pay.netSalary / 100, pay.id || (isAr ? 'تقديري قبل الاعتماد' : 'Estimate before approval'), pay.status]),
        ], `payroll-${month}.csv`)}>{isAr ? 'تصدير الرواتب CSV' : 'Export payroll CSV'}</Button>
      </div>

      {isFutureMonth && (
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          {isAr
            ? 'هذا شهر مستقبلي للعرض فقط؛ لا يمكن اعتماد قسيمة أو صرف راتب قبل حلول الشهر.'
            : 'This future month is view-only; payslips and salary payments cannot be posted before the month begins.'}
        </p>
      )}

      <MetricInfo isAr={isAr} label={isAr ? 'الترحيل المحاسبي' : 'Accounting posting'}><p className="text-xs text-slate-600">{isAr
        ? 'عند اعتماد القسيمة: يُرحّل الخصم اليدوي إلى حساب 2390 «استقطاعات رواتب مستحقة»، وقسط السلفة إلى 1140، والتأمينات إلى 2400. المسودة غير المعتمدة لا تُرحّل قيدًا.'
        : 'On payslip approval, manual deductions post to 2390 Payroll Deductions Payable, advances to 1140 and GOSI to 2400. Unapproved drafts do not post a journal.'}</p></MetricInfo>

      {loadError ? (
        <div role="alert" className="rounded-lg border border-red-200 p-4 text-sm text-red-700">
          <p>{isAr ? 'تعذّر تحميل مسير الرواتب لهذه الفترة.' : 'Unable to load payroll for this period.'}</p>
          <Button variant="outline" className="mt-2" onClick={() => setReload(value => value + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
        </div>
      ) : loading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : <>
      {/* Summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="text-center py-4">
          <p className="text-xs text-slate-500 mb-1">{isAr ? 'إجمالي الرواتب (يشمل التقديرات)' : 'Gross payroll (includes estimates)'}</p>
          <p className="text-xl font-bold text-slate-900">{fmt(totalGross)}</p>
        </Card>
        <Card className="text-center py-4">
          <p className="text-xs text-slate-500 mb-1">{isAr ? 'صافي المصروف' : 'Net Paid'}</p>
          <p className="text-xl font-bold text-emerald-600">{fmt(totalPaid)}</p>
        </Card>
        <Card className="text-center py-4">
          <p className="text-xs text-slate-500 mb-1">{isAr ? 'المتبقي المعتمد غير المصروف' : 'Approved net outstanding'}</p>
          <p className="text-xl font-bold text-amber-600">{fmt(totalPending)}</p>
        </Card>
      </div>

      <MetricInfo isAr={isAr}><p className="text-xs text-content-secondary">{isAr ? 'المؤشرات تخص الموظفين المعروضين. القسائم المعتمدة منفصلة عن التقديرات قبل التأمينات؛ لا تُعتبر التقديرات ذممًا مرحلة.' : 'Metrics cover displayed employees. Approved payslips are separate from pre-GOSI estimates; estimates are not posted liabilities.'}</p></MetricInfo>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2"><Card><p>{isAr ? 'صافي المعتمد' : 'Approved payslip net'}</p><bdi>{fmt(approvedNet)}</bdi></Card><Card><p>{isAr ? 'غير معتمد (تقديري قبل التأمينات)' : 'Unapproved estimate before GOSI'}</p><bdi>{fmt(estimatedNet)}</bdi></Card></div>
      {/* Table */}
      {rows.length === 0 ? (
        <EmptyState
          icon={<Banknote size={48} />}
          title={isAr ? 'لا يوجد موظفون نشطون' : 'No active employees'}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-surface-border shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                {[
                  isAr ? 'الموظف' : 'Employee',
                  isAr ? 'الراتب الأساسي' : 'Base Salary',
                  isAr ? 'البدلات والمكافآت' : 'Allowances & Bonus',
                  isAr ? 'خصومات' : 'Deductions',
                  isAr ? 'الصافي' : 'Net Salary',
                  isAr ? 'الحالة' : 'Status',
                  '',
                ].map((h, i) => (
                  <th key={i} className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {rows.map(({ emp, pay }) => {
                const name    = isAr ? emp.nameAr : (emp.nameEn || emp.nameAr);
                const editing = showEditId === emp.id;
                const net = pay.netSalary;
                return (
                  <tr key={emp.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-full bg-brand-100 flex items-center justify-center">
                          <span className="text-xs font-bold text-brand-700">{name.slice(0, 2)}</span>
                        </div>
                        <span className="font-medium text-slate-900">{name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700 whitespace-nowrap">{fmt(pay.baseSalary)}</td>
                    <td className="px-4 py-3 text-emerald-600 whitespace-nowrap">
                      {editing ? (
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-slate-500">{fmt(pay.recurringAllowances)} +</span>
                          <input value={editBonus} onChange={e => setEditBonus(e.target.value)}
                            className="w-24 rounded border border-slate-200 px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500" dir="ltr" />
                        </div>
                      ) : fmt(pay.recurringAllowances + (pay.bonus ?? 0))}
                    </td>
                    <td className="px-4 py-3 text-red-500 whitespace-nowrap">
                      {editing ? (
                        <input value={editDeduct} onChange={e => setEditDeduct(e.target.value)}
                          className="w-24 rounded border border-slate-200 px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-brand-500" dir="ltr" />
                      ) : fmt(pay.deductions + (pay.id ? 0 : pay.advanceDeduction))}
                      {pay.advanceDeduction > 0 && (
                        <p className="mt-1 text-xs text-slate-600">{isAr ? 'قسط السلفة' : 'Advance installment'} · {fmt(pay.advanceDeduction)}</p>
                      )}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-900 whitespace-nowrap">
                      {fmt(net)}
                      {!pay.id && <p className="mt-1 text-xs font-normal text-slate-600">{isAr ? 'تقديري قبل التأمينات' : 'Estimated before GOSI'}</p>}
                      {!pay.id && drafts[draftKey(emp.id)] && <p className="mt-1 text-xs font-normal text-amber-700">{isAr ? 'مسودة في هذه الصفحة · لم تُعتمد' : 'Draft on this page · not approved'}</p>}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={pay.status === 'paid' ? 'success' : 'warning'}>
                        {pay.status === 'paid'
                          ? (isAr ? 'مدفوع' : 'Paid')
                          : pay.status === 'partial' ? (isAr ? 'صرف جزئي' : 'Partially paid') : (isAr ? 'لم يُدفع' : 'Unpaid')}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      {editing ? (
                        <div className="flex items-center gap-2">
                          <Button size="sm" onClick={() => saveAdjustments(emp, pay)} disabled={saving}>
                            {saving ? <Spinner size="sm" /> : (isAr ? 'اعتماد وحفظ القسيمة' : 'Approve and save payslip')}
                          </Button>
                          <Button size="sm" variant="ghost" disabled={saving} onClick={() => closeDraft(emp, pay)}>
                            {isAr ? 'إغلاق المسودة' : 'Close draft'}
                          </Button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          {!pay.id && (
                            <button onClick={() => openEdit(emp, pay)}
                              className="text-xs text-slate-500 hover:text-slate-700 font-medium">
                              {isAr ? 'تعديل' : 'Adjust'}
                            </button>
                          )}
                          {pay.status === 'unpaid' ? (
                            <Button size="sm" onClick={() => markPaid(emp, pay)}
                              disabled={actionId === emp.id || isFutureMonth}
                              title={isFutureMonth ? (isAr ? 'لا يمكن صرف راتب لشهر مستقبلي' : 'Future payroll cannot be paid') : undefined}>
                              {actionId === emp.id ? <Spinner size="sm" /> : <CreditCard size={13} />}
                              {pay.id ? (isAr ? 'صرف القسيمة المعتمدة' : 'Pay approved payslip') : (isAr ? 'اعتماد القسيمة ثم صرفها' : 'Approve payslip and pay')}
                            </Button>
                          ) : <span className="text-xs text-content-secondary">{pay.status === 'partial' ? (isAr ? 'صرف جزئي مسجل؛ راجع مسؤول الرواتب' : 'Partial disbursement recorded; review payroll') : (isAr ? 'صرف مثبت' : 'Posted')}</span>}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      </>}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 3 – Leave Requests
// ═══════════════════════════════════════════════════════════════════════════════

interface LeaveFormState {
  employeeId: string;
  type: LeaveType;
  fromDate: string;
  toDate: string;
  reason: string;
}
const EMPTY_LEAVE_FORM: LeaveFormState = { employeeId: '', type: 'annual', fromDate: '', toDate: '', reason: '' };

function LeavesTab({ isAr, agencyId, locale }: { isAr: boolean; agencyId: string; locale: string }) {
  const [leaves, setLeaves]         = useState<LeaveRequest[]>([]);
  const [employees, setEmployees]   = useState<Employee[]>([]);
  const [loading, setLoading]       = useState(true);
  const [showForm, setShowForm]     = useState(false);
  const [form, setForm]             = useState<LeaveFormState>(EMPTY_LEAVE_FORM);
  const [saving, setSaving]         = useState(false);
  const [actionId, setActionId]     = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<LeaveStatus | 'all'>('all');

  useEffect(() => {
    if (!agencyId) { setLoading(false); return; }
    fetchAllEmployees()
      .then(data => setEmployees(data))
      .catch(() => {});
  }, [agencyId]);

  // Resolve employee display names at render time from a memoized map. Keeping this
  // out of the leave-fetch effect avoids a refetch loop on the (new-reference-every-load)
  // `employees` array and the UUID-name flash before employees resolve.
  const empNameMap = useMemo(
    () => new Map(employees.map(e => [e.id, isAr ? e.nameAr : (e.nameEn || e.nameAr)])),
    [employees, isAr],
  );

  useEffect(() => {
    if (!agencyId) { setLoading(false); return; }
    setLoading(true);
    fetchAllPages<{ id: string; agencyId: string; employeeId: string; type: string; startDate: string; endDate: string; status: string; notes: string | null; createdAt: string }>('/api/leave-requests', 'leaveRequests')
      .then(data => {
        setLeaves(data.map(r => ({
          id:           r.id,
          employeeId:   r.employeeId,
          employeeName: '',                       // resolved at render via empNameMap
          type:         r.type as LeaveType,
          fromDate:     r.startDate,
          toDate:       r.endDate,
          reason:       r.notes ?? '',
          status:       r.status as LeaveStatus,
          agencyId:     r.agencyId,
          createdAt:    new Date(r.createdAt).getTime(),
        })));
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [agencyId]);

  async function handleAdd() {
    if (!form.employeeId || !form.fromDate || !form.toDate || !agencyId) return;
    setSaving(true);
    try {
      const result = await apiFetch<{ success: boolean; id: string }>('/api/leave-requests', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: form.employeeId,
          type:       form.type,
          startDate:  form.fromDate,
          endDate:    form.toDate,
          notes:      form.reason || undefined,
        }),
      });
      const emp = employees.find(e => e.id === form.employeeId);
      const newLeave: LeaveRequest = {
        id:           result.id,
        employeeId:   form.employeeId,
        employeeName: emp ? (isAr ? emp.nameAr : (emp.nameEn || emp.nameAr)) : '',
        type:         form.type,
        fromDate:     form.fromDate,
        toDate:       form.toDate,
        reason:       form.reason,
        status:       'pending',
        agencyId,
        createdAt:    Date.now(),
      };
      setLeaves(prev => [newLeave, ...prev]);
      setForm(EMPTY_LEAVE_FORM);
      setShowForm(false);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function updateStatus(leave: LeaveRequest, status: LeaveStatus) {
    setActionId(leave.id);
    try {
      await apiFetch(`/api/leave-requests/${leave.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setLeaves(prev => prev.map(l => l.id === leave.id ? { ...l, status } : l));
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setActionId(null);
    }
  }

  const filtered = statusFilter === 'all' ? leaves : leaves.filter(l => l.status === statusFilter);

  const statuses: (LeaveStatus | 'all')[] = ['all', 'pending', 'approved', 'rejected'];
  const statusColors: Record<LeaveStatus, string> = {
    pending:  'bg-amber-100 text-amber-700',
    approved: 'bg-emerald-100 text-emerald-700',
    rejected: 'bg-red-100 text-red-700',
  };
  const statusLabels: Record<LeaveStatus, { ar: string; en: string }> = {
    pending:  { ar: 'معلق',   en: 'Pending' },
    approved: { ar: 'موافق',  en: 'Approved' },
    rejected: { ar: 'مرفوض', en: 'Rejected' },
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex gap-2 flex-wrap">
          {statuses.map(s => (
            <button key={s} onClick={() => setStatusFilter(s)}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                statusFilter === s ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}>
              {s === 'all'
                ? (isAr ? 'الكل' : 'All')
                : (isAr ? statusLabels[s].ar : statusLabels[s].en)}
            </button>
          ))}
        </div>
        <Button size="sm" onClick={() => setShowForm(true)}>
          <Plus size={15} />
          {isAr ? 'طلب إجازة' : 'New Request'}
        </Button>
      </div>

      {/* Form */}
      {showForm && (
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-slate-900">{isAr ? 'إضافة طلب إجازة' : 'Add Leave Request'}</h2>
            <button onClick={() => { setShowForm(false); setForm(EMPTY_LEAVE_FORM); }}
              className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>{isAr ? 'الموظف *' : 'Employee *'}</label>
              <select value={form.employeeId} onChange={e => setForm(p => ({ ...p, employeeId: e.target.value }))}
                className={inputCls}>
                <option value="">{isAr ? 'اختر موظفاً...' : 'Select employee...'}</option>
                {employees.map(emp => (
                  <option key={emp.id} value={emp.id}>
                    {isAr ? emp.nameAr : (emp.nameEn || emp.nameAr)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'نوع الإجازة' : 'Leave Type'}</label>
              <select value={form.type} onChange={e => setForm(p => ({ ...p, type: e.target.value as LeaveType }))}
                className={inputCls}>
                {(Object.keys(LEAVE_TYPE_LABELS) as LeaveType[]).map(t => (
                  <option key={t} value={t}>{isAr ? LEAVE_TYPE_LABELS[t].ar : LEAVE_TYPE_LABELS[t].en}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'من تاريخ *' : 'From Date *'}</label>
              <input value={form.fromDate} onChange={e => setForm(p => ({ ...p, fromDate: e.target.value }))}
                className={inputCls} type="date" dir="ltr" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'إلى تاريخ *' : 'To Date *'}</label>
              <input value={form.toDate} onChange={e => setForm(p => ({ ...p, toDate: e.target.value }))}
                className={inputCls} type="date" dir="ltr" />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls}>{isAr ? 'السبب' : 'Reason'}</label>
              <textarea value={form.reason} onChange={e => setForm(p => ({ ...p, reason: e.target.value }))}
                className={inputCls} rows={3} />
            </div>
          </div>
          <div className="flex gap-3 mt-4 justify-end">
            <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setForm(EMPTY_LEAVE_FORM); }}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button size="sm" onClick={handleAdd} disabled={saving || !form.employeeId || !form.fromDate || !form.toDate}>
              {saving ? <Spinner size="sm" /> : <Check size={14} />}
              {isAr ? 'إرسال' : 'Submit'}
            </Button>
          </div>
        </Card>
      )}

      {/* Table */}
      {loading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<CalendarDays size={48} />}
          title={isAr ? 'لا توجد طلبات إجازة' : 'No leave requests'}
          description={isAr ? 'لا توجد طلبات في هذه الفئة' : 'No requests in this category'}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border border-surface-border shadow-sm">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                {[
                  isAr ? 'الموظف' : 'Employee',
                  isAr ? 'نوع الإجازة' : 'Type',
                  isAr ? 'من' : 'From',
                  isAr ? 'إلى' : 'To',
                  isAr ? 'الأيام' : 'Days',
                  isAr ? 'السبب' : 'Reason',
                  isAr ? 'الحالة' : 'Status',
                  '',
                ].map((h, i) => (
                  <th key={i} className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {filtered.map(leave => {
                const days = leave.fromDate && leave.toDate
                  ? Math.max(1, Math.ceil((new Date(leave.toDate).getTime() - new Date(leave.fromDate).getTime()) / 86400000) + 1)
                  : '—';
                return (
                  <tr key={leave.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">{empNameMap.get(leave.employeeId) || leave.employeeName || leave.employeeId}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-100 text-slate-700">
                        {isAr ? LEAVE_TYPE_LABELS[leave.type].ar : LEAVE_TYPE_LABELS[leave.type].en}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap" dir="ltr">{leave.fromDate}</td>
                    <td className="px-4 py-3 text-slate-600 whitespace-nowrap" dir="ltr">{leave.toDate}</td>
                    <td className="px-4 py-3 text-slate-600 text-center">{days}</td>
                    <td className="px-4 py-3 text-slate-500 max-w-[200px] truncate">{leave.reason || '—'}</td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${statusColors[leave.status]}`}>
                        {isAr ? statusLabels[leave.status].ar : statusLabels[leave.status].en}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {leave.status === 'pending' && (
                        <div className="flex items-center gap-2">
                          <button onClick={() => updateStatus(leave, 'approved')}
                            disabled={actionId === leave.id}
                            className="flex items-center gap-1 text-xs text-emerald-600 hover:text-emerald-800 font-medium">
                            {actionId === leave.id ? <Spinner size="sm" /> : <ThumbsUp size={13} />}
                            {isAr ? 'موافقة' : 'Approve'}
                          </button>
                          <button onClick={() => updateStatus(leave, 'rejected')}
                            disabled={actionId === leave.id}
                            className="flex items-center gap-1 text-xs text-red-500 hover:text-red-700 font-medium">
                            <ThumbsDown size={13} />
                            {isAr ? 'رفض' : 'Reject'}
                          </button>
                        </div>
                      )}
                      {leave.status !== 'pending' && (
                        <button onClick={() => updateStatus(leave, 'pending')}
                          className="text-xs text-slate-400 hover:text-slate-600 font-medium">
                          {isAr ? 'إعادة فتح' : 'Reopen'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tab 4 – Departments
// ═══════════════════════════════════════════════════════════════════════════════

function DepartmentsTab({ isAr, agencyId, locale }: { isAr: boolean; agencyId: string; locale: string }) {
  const [departments, setDepartments] = useState<Department[]>([]);
  const [employees, setEmployees]     = useState<Employee[]>([]);
  const [loading, setLoading]         = useState(true);
  const [showForm, setShowForm]       = useState(false);
  const [editDept, setEditDept]       = useState<Department | null>(null);
  const [nameAr, setNameAr]           = useState('');
  const [nameEn, setNameEn]           = useState('');
  const [saving, setSaving]           = useState(false);
  const [deletingId, setDeletingId]   = useState<string | null>(null);
  const [tick, setTick]               = useState(0);

  useEffect(() => {
    if (!agencyId) { setLoading(false); return; }
    setLoading(true);
    Promise.all([
      apiFetch<{ departments: Department[] }>('/api/departments'),
      fetchAllEmployees(),
    ]).then(([departmentData, employeeData]) => {
      setDepartments(departmentData.departments);
      setEmployees(employeeData.filter(e => e.isActive));
    }).finally(() => setLoading(false));
  }, [agencyId, tick]);

  function openAdd() {
    setEditDept(null);
    setNameAr('');
    setNameEn('');
    setShowForm(true);
  }

  function openEdit(dept: Department) {
    setEditDept(dept);
    setNameAr(dept.nameAr);
    setNameEn(dept.nameEn ?? '');
    setShowForm(true);
  }

  async function handleSave() {
    if (!nameAr) return;
    setSaving(true);
    try {
      if (editDept) {
        await apiFetch(`/api/departments/${editDept.id}`, {
          method: 'PATCH', body: JSON.stringify({ nameAr, nameEn }),
        });
      } else {
        await apiFetch('/api/departments', {
          method: 'POST', body: JSON.stringify({ nameAr, nameEn }),
        });
      }
      setShowForm(false);
      setEditDept(null);
      setNameAr('');
      setNameEn('');
      setTick(value => value + 1);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(dept: Department) {
    setDeletingId(dept.id);
    try {
      await apiFetch(`/api/departments/${dept.id}`, { method: 'DELETE' });
      setTick(value => value + 1);
    } finally {
      setDeletingId(null);
    }
  }

  function empCountForDept(dept: Department): number {
    return employees.filter(e => e.departmentId === dept.id).length;
  }

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <Button size="sm" onClick={openAdd}>
          <Plus size={15} />
          {isAr ? 'قسم جديد' : 'New Department'}
        </Button>
      </div>

      {/* Form */}
      {showForm && (
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-slate-900">
              {editDept ? (isAr ? 'تعديل القسم' : 'Edit Department') : (isAr ? 'إضافة قسم جديد' : 'Add Department')}
            </h2>
            <button onClick={() => { setShowForm(false); setEditDept(null); }}
              className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>{isAr ? 'اسم القسم بالعربية *' : 'Name (Arabic) *'}</label>
              <input value={nameAr} onChange={e => setNameAr(e.target.value)}
                className={inputCls} dir="rtl" />
            </div>
            <div>
              <label className={labelCls}>{isAr ? 'اسم القسم بالإنجليزية' : 'Name (English)'}</label>
              <input value={nameEn} onChange={e => setNameEn(e.target.value)}
                className={inputCls} dir="ltr" />
            </div>
          </div>
          <div className="flex gap-3 mt-4 justify-end">
            <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditDept(null); }}>
              {isAr ? 'إلغاء' : 'Cancel'}
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving || !nameAr}>
              {saving ? <Spinner size="sm" /> : <Check size={14} />}
              {isAr ? 'حفظ' : 'Save'}
            </Button>
          </div>
        </Card>
      )}

      {/* Departments list */}
      {loading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : departments.length === 0 ? (
        <EmptyState
          icon={<Building2 size={48} />}
          title={isAr ? 'لا توجد أقسام' : 'No departments'}
          description={isAr ? 'أضف أول قسم للبدء' : 'Add your first department to get started'}
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {departments.map(dept => {
            const count = empCountForDept(dept);
            return (
              <Card key={dept.id} className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-brand-50 flex items-center justify-center flex-shrink-0">
                    <Building2 size={20} className="text-brand-600" />
                  </div>
                  <div>
                    <p className="font-semibold text-slate-900">{isAr ? dept.nameAr : (dept.nameEn || dept.nameAr)}</p>
                    <div className="flex items-center gap-1 mt-0.5 text-xs text-slate-500">
                      <Users size={11} />
                      <span>{count} {isAr ? 'موظف' : 'employees'}</span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => openEdit(dept)}
                    className="text-xs text-brand-600 hover:text-brand-800 font-medium">
                    {isAr ? 'تعديل' : 'Edit'}
                  </button>
                  <button onClick={() => handleDelete(dept)}
                    disabled={deletingId === dept.id}
                    className="text-xs text-red-500 hover:text-red-700 font-medium disabled:opacity-50">
                    {deletingId === dept.id ? <Spinner size="sm" /> : (isAr ? 'حذف' : 'Delete')}
                  </button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Types for Shifts & Attendance ────────────────────────────────────────────

interface Shift {
  id: string; nameAr: string; nameEn?: string;
  startTime: string; endTime: string;
  daysOfWeek?: number[]; isDefault: boolean; isActive: boolean;
}

interface AttendanceRecord {
  id: string; employeeId: string; date: string;
  checkIn: string | null; checkOut: string | null;
  status: string; workMinutes: number; notes?: string;
}

const DAY_LABELS_AR = ['أحد','اثنين','ثلاثاء','أربعاء','خميس','جمعة','سبت'];
const DAY_LABELS_EN = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];

const ATT_STATUS_AR: Record<string, string> = {
  present: 'حاضر', absent: 'غائب', late: 'متأخر', half_day: 'نصف يوم', on_leave: 'إجازة',
};
const ATT_STATUS_EN: Record<string, string> = {
  present: 'Present', absent: 'Absent', late: 'Late', half_day: 'Half Day', on_leave: 'On Leave',
};
const ATT_BADGE: Record<string, string> = {
  present: 'bg-emerald-100 text-emerald-700',
  absent:  'bg-red-100 text-red-700',
  late:    'bg-amber-100 text-amber-700',
  half_day:'bg-sky-100 text-sky-700',
  on_leave:'bg-slate-100 text-slate-600',
};

// ─── Shifts Tab ───────────────────────────────────────────────────────────────

function ShiftsTab({ isAr, agencyId }: { isAr: boolean; agencyId: string; locale: string }) {
  const [shifts, setShifts]       = useState<Shift[]>([]);
  const [loading, setLoading]     = useState(true);
  const [showForm, setShowForm]   = useState(false);
  const [editShift, setEditShift] = useState<Shift | null>(null);
  const [saving, setSaving]       = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [nameAr, setNameAr]       = useState('');
  const [nameEn, setNameEn]       = useState('');
  const [startTime, setStartTime] = useState('08:00');
  const [endTime, setEndTime]     = useState('17:00');
  const [selDays, setSelDays]     = useState<number[]>([0,1,2,3,4]);

  useEffect(() => {
    if (!agencyId) return;
    apiFetch<{ shifts: Shift[] }>('/api/employees/shifts')
      .then(d => setShifts(d.shifts)).catch(() => {}).finally(() => setLoading(false));
  }, [agencyId]);

  function openAdd() {
    setEditShift(null); setNameAr(''); setNameEn('');
    setStartTime('08:00'); setEndTime('17:00'); setSelDays([0,1,2,3,4]);
    setShowForm(true);
  }
  function openEdit(s: Shift) {
    setEditShift(s); setNameAr(s.nameAr); setNameEn(s.nameEn ?? '');
    setStartTime(s.startTime); setEndTime(s.endTime); setSelDays(s.daysOfWeek ?? []);
    setShowForm(true);
  }
  function toggleDay(d: number) {
    setSelDays(prev => prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d]);
  }

  async function handleSave() {
    if (!nameAr || !startTime || !endTime) return;
    setSaving(true);
    try {
      const payload = { nameAr, nameEn: nameEn || undefined, startTime, endTime, daysOfWeek: selDays };
      if (editShift) {
        await apiFetch(`/api/employees/shifts/${editShift.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        setShifts(prev => prev.map(s => s.id === editShift.id ? { ...s, ...payload } : s));
      } else {
        const res = await apiFetch<{ id: string }>('/api/employees/shifts', { method: 'POST', body: JSON.stringify(payload) });
        setShifts(prev => [...prev, { id: res.id, ...payload, isDefault: false, isActive: true }]);
      }
      setShowForm(false); setEditShift(null);
    } catch (e) { console.error(e); } finally { setSaving(false); }
  }

  async function handleDelete(s: Shift) {
    setDeletingId(s.id);
    try {
      await apiFetch(`/api/employees/shifts/${s.id}`, { method: 'DELETE' });
      setShifts(prev => prev.filter(x => x.id !== s.id));
    } catch (e) { console.error(e); } finally { setDeletingId(null); }
  }

  return (
    <div className="space-y-5">
      <div className="flex justify-end">
        <Button size="sm" onClick={openAdd}><Plus size={15} />{isAr ? 'وردية جديدة' : 'New Shift'}</Button>
      </div>

      {showForm && (
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-slate-900">
              {editShift ? (isAr ? 'تعديل الوردية' : 'Edit Shift') : (isAr ? 'إضافة وردية' : 'Add Shift')}
            </h2>
            <button onClick={() => { setShowForm(false); setEditShift(null); }}
              className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div><label className={labelCls}>{isAr ? 'الاسم بالعربية *' : 'Name (Arabic) *'}</label>
              <input value={nameAr} onChange={e => setNameAr(e.target.value)} className={inputCls} dir="rtl" /></div>
            <div><label className={labelCls}>{isAr ? 'الاسم بالإنجليزية' : 'Name (English)'}</label>
              <input value={nameEn} onChange={e => setNameEn(e.target.value)} className={inputCls} dir="ltr" /></div>
            <div><label className={labelCls}>{isAr ? 'وقت البداية *' : 'Start Time *'}</label>
              <input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} className={inputCls} /></div>
            <div><label className={labelCls}>{isAr ? 'وقت النهاية *' : 'End Time *'}</label>
              <input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} className={inputCls} /></div>
          </div>
          <div className="mt-4">
            <label className={labelCls}>{isAr ? 'أيام الدوام' : 'Work Days'}</label>
            <div className="flex gap-2 flex-wrap mt-1">
              {(isAr ? DAY_LABELS_AR : DAY_LABELS_EN).map((day, i) => (
                <button key={i} type="button" onClick={() => toggleDay(i)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    selDays.includes(i) ? 'bg-brand-600 text-white border-brand-600' : 'bg-white text-slate-600 border-slate-200 hover:border-brand-300'
                  }`}>{day}</button>
              ))}
            </div>
          </div>
          <div className="flex gap-3 mt-4 justify-end">
            <Button variant="ghost" size="sm" onClick={() => { setShowForm(false); setEditShift(null); }}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
            <Button size="sm" onClick={handleSave} disabled={saving || !nameAr}>
              {saving ? <Spinner size="sm" /> : <Check size={14} />}{isAr ? 'حفظ' : 'Save'}
            </Button>
          </div>
        </Card>
      )}

      {loading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : shifts.length === 0 ? (
        <EmptyState icon={<Clock size={48} />}
          title={isAr ? 'لا توجد ورديات' : 'No shifts'}
          description={isAr ? 'أضف أول وردية لتنظيم مواعيد الدوام' : 'Add your first shift to organize work schedules'} />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          {shifts.map(shift => (
            <Card key={shift.id}>
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-brand-50 flex items-center justify-center flex-shrink-0">
                    <Clock size={20} className="text-brand-600" />
                  </div>
                  <div>
                    <p className="font-semibold text-slate-900">{isAr ? shift.nameAr : (shift.nameEn || shift.nameAr)}</p>
                    <p className="text-sm text-slate-500 mt-0.5 tabular-nums">{shift.startTime} — {shift.endTime}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => openEdit(shift)} className="text-xs text-brand-600 hover:text-brand-800 font-medium">
                    {isAr ? 'تعديل' : 'Edit'}</button>
                  <button onClick={() => handleDelete(shift)} disabled={deletingId === shift.id}
                    className="text-xs text-red-500 hover:text-red-700 font-medium disabled:opacity-50">
                    {deletingId === shift.id ? <Spinner size="sm" /> : (isAr ? 'حذف' : 'Delete')}</button>
                </div>
              </div>
              {(shift.daysOfWeek ?? []).length > 0 && (
                <div className="flex gap-1 flex-wrap mt-3">
                  {(shift.daysOfWeek ?? []).map(d => (
                    <span key={d} className="px-2 py-0.5 bg-brand-50 text-brand-700 text-[11px] rounded-full">
                      {isAr ? DAY_LABELS_AR[d] : DAY_LABELS_EN[d]}
                    </span>
                  ))}
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Attendance Tab ───────────────────────────────────────────────────────────

function AttendanceTab({ isAr, agencyId, locale }: { isAr: boolean; agencyId: string; locale: string }) {
  const today = todayIsoDate();
  const [records, setRecords]         = useState<AttendanceRecord[]>([]);
  const [empList, setEmpList]         = useState<Employee[]>([]);
  const [loading, setLoading]         = useState(true);
  const [filterMonth, setFilterMonth] = useState(currentMonth());
  const [filterEmp, setFilterEmp]     = useState('');
  const [showForm, setShowForm]       = useState(false);
  const [editRecord, setEditRecord]   = useState<AttendanceRecord | null>(null);
  const [saving, setSaving]           = useState(false);
  const [error, setError]             = useState('');
  const [fEmpId, setFEmpId]           = useState('');
  const [fDate, setFDate]             = useState(today);
  const [fStatus, setFStatus]         = useState('present');
  const [fIn, setFIn]                 = useState('');
  const [fOut, setFOut]               = useState('');
  const [fNextDay, setFNextDay] = useState(false);
  const [fNotes, setFNotes]           = useState('');

  useEffect(() => {
    if (!agencyId) return;
    fetchAllEmployees().then(setEmpList).catch(() => {});
  }, [agencyId]);

  useEffect(() => {
    if (!agencyId) return;
    setLoading(true);
    const q = new URLSearchParams({ month: filterMonth });
    if (filterEmp) q.set('employeeId', filterEmp);
    apiFetch<{ attendance: AttendanceRecord[] }>(`/api/employees/attendance?${q}`)
      .then(d => { setRecords(d.attendance); setError(''); })
      .catch((err: Error) => setError(err.message))
      .finally(() => setLoading(false));
  }, [agencyId, filterMonth, filterEmp]);

  function empName(id: string) {
    const e = empList.find(x => x.id === id);
    return e ? (isAr ? e.nameAr : (e.nameEn || e.nameAr)) : id;
  }
  function fmtTime(iso: string | null) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleTimeString(locale === 'ar' ? 'ar-SA' : 'en-US', { hour: '2-digit', minute: '2-digit' }); }
    catch { return '—'; }
  }
  function fmtMins(m: number) {
    const hours = Math.floor(m / 60);
    const minutes = m % 60;
    return isAr ? `${hours} س ${minutes} د` : `${hours}h ${minutes}m`;
  }

  function openAdd() {
    setEditRecord(null);
    setFEmpId('');
    setFDate(today);
    setFStatus('present');
    setFIn('');
    setFOut('');
    setFNextDay(false);
    setFNotes('');
    setError('');
    setShowForm(true);
  }

  function openEdit(record: AttendanceRecord) {
    setEditRecord(record);
    setFEmpId(record.employeeId);
    setFDate(record.date);
    setFStatus(record.status);
    setFIn(attendanceTimeInput(record.checkIn));
    setFOut(attendanceTimeInput(record.checkOut));
    setFNextDay(Boolean(record.checkIn && record.checkOut && attendanceTimeInput(record.checkOut) <= attendanceTimeInput(record.checkIn)));
    setFNotes(record.notes ?? '');
    setError('');
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditRecord(null);
  }

  function changeStatus(status: string) {
    setFStatus(status);
    if (status === 'absent' || status === 'on_leave') {
      setFIn('');
      setFOut('');
    }
  }

  async function handleSave() {
    if (!fEmpId || !fDate) return;
    setSaving(true);
    setError('');
    try {
      const mode = editRecord ? 'edit' : 'create';
      const payload = buildAttendanceMutation({
        employeeId: fEmpId,
        date: fDate,
        status: fStatus,
        checkIn: fIn,
        checkOut: fOut,
        nextDay: fNextDay,
        notes: fNotes,
      }, mode);
      await apiFetch(editRecord ? `/api/employees/attendance/${editRecord.id}` : '/api/employees/attendance', {
        method: editRecord ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
      });
      const selectedMonth = fDate.slice(0, 7);
      const q = new URLSearchParams({ month: selectedMonth });
      if (filterEmp) q.set('employeeId', filterEmp);
      const d = await apiFetch<{ attendance: AttendanceRecord[] }>(`/api/employees/attendance?${q}`);
      setRecords(d.attendance);
      setFilterMonth(selectedMonth);
      closeForm();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const timeDisabled = fStatus === 'absent' || fStatus === 'on_leave';

  return (
    <div className="space-y-5">
      {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div> : null}
      <Card>
        <p className="mb-3 text-sm text-slate-600">
          {isAr ? 'سجّل حالة الحضور لكل يوم. وقت الدخول والخروج اختياريان ويُحسب عدد الساعات عند إدخالهما معًا.'
            : 'Record attendance by day. Check-in and check-out are optional. Hours are calculated when both times are entered.'}
        </p>
        <div className="flex flex-wrap gap-3 items-end">
          <div><label className={labelCls}>{isAr ? 'الشهر' : 'Month'}</label>
            <input type="month" value={filterMonth} onChange={e => setFilterMonth(e.target.value)} className={inputCls + ' w-44'} /></div>
          <div><label className={labelCls}>{isAr ? 'الموظف' : 'Employee'}</label>
            <select value={filterEmp} onChange={e => setFilterEmp(e.target.value)} className={inputCls + ' w-48'}>
              <option value="">{isAr ? 'جميع الموظفين' : 'All Employees'}</option>
              {empList.map(e => <option key={e.id} value={e.id}>{isAr ? e.nameAr : (e.nameEn || e.nameAr)}</option>)}
            </select></div>
          <Button size="sm" onClick={openAdd}>
            <Plus size={15} />{isAr ? 'تسجيل حضور' : 'Record'}
          </Button>
        </div>
      </Card>

      {showForm && (
        <Card>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-slate-900">
              {editRecord ? (isAr ? 'تعديل سجل الحضور' : 'Edit Attendance') : (isAr ? 'تسجيل حضور' : 'Record Attendance')}
            </h2>
            <button aria-label={isAr ? 'إغلاق' : 'Close'} onClick={closeForm} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div><label className={labelCls}>{isAr ? 'الموظف *' : 'Employee *'}</label>
              <select value={fEmpId} onChange={e => setFEmpId(e.target.value)} disabled={Boolean(editRecord)} className={`${inputCls} disabled:bg-slate-50 disabled:text-slate-500`}>
                <option value="">{isAr ? 'اختر' : 'Select'}</option>
                {empList.map(e => <option key={e.id} value={e.id}>{isAr ? e.nameAr : (e.nameEn || e.nameAr)}</option>)}
              </select></div>
            <div><label className={labelCls}>{isAr ? 'التاريخ *' : 'Date *'}</label>
              <input type="date" value={fDate} onChange={e => setFDate(e.target.value)} disabled={Boolean(editRecord)} className={`${inputCls} disabled:bg-slate-50 disabled:text-slate-500`} /></div>
            <div><label className={labelCls}>{isAr ? 'الحالة' : 'Status'}</label>
              <select value={fStatus} onChange={e => changeStatus(e.target.value)} className={inputCls}>
                {Object.entries(ATT_STATUS_AR).map(([k, v]) => (
                  <option key={k} value={k}>{isAr ? v : ATT_STATUS_EN[k]}</option>
                ))}
              </select></div>
            <div><label className={labelCls}>{isAr ? 'وقت الدخول' : 'Check-in'}</label>
              <input type="time" value={fIn} onChange={e => setFIn(e.target.value)} disabled={timeDisabled} className={`${inputCls} disabled:bg-slate-50`} /></div>
            <div><label className={labelCls}>{isAr ? 'وقت الخروج' : 'Check-out'}</label>
              <input type="time" value={fOut} onChange={e => setFOut(e.target.value)} disabled={timeDisabled} className={`${inputCls} disabled:bg-slate-50`} /></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={fNextDay} disabled={timeDisabled} onChange={e => setFNextDay(e.target.checked)} />{isAr ? 'الانصراف في اليوم التالي (وردية ليلية)' : 'Check-out next day (overnight shift)'}</label>
            <div><label className={labelCls}>{isAr ? 'ملاحظات' : 'Notes'}</label>
              <input value={fNotes} onChange={e => setFNotes(e.target.value)} className={inputCls} /></div>
          </div>
          <div className="flex gap-3 mt-4 justify-end">
            <Button variant="ghost" size="sm" onClick={closeForm}>{isAr ? 'إلغاء' : 'Cancel'}</Button>
            <Button size="sm" onClick={handleSave} disabled={saving || !fEmpId}>
              {saving ? <Spinner size="sm" /> : <Check size={14} />}
              {editRecord ? (isAr ? 'حفظ التعديلات' : 'Save Changes') : (isAr ? 'حفظ' : 'Save')}
            </Button>
          </div>
        </Card>
      )}

      {loading ? (
        <div className="flex justify-center py-16"><Spinner size="lg" /></div>
      ) : records.length === 0 ? (
        <EmptyState icon={<UserCheck size={48} />}
          title={isAr ? 'لا توجد سجلات حضور' : 'No attendance records'}
          description={isAr ? 'سجّل حضور الموظفين لهذا الشهر' : 'Record employee attendance for this month'} />
      ) : (
        <Card padding="none">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide">{isAr ? 'الموظف' : 'Employee'}</th>
                  <th className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide">{isAr ? 'التاريخ' : 'Date'}</th>
                  <th className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide hidden sm:table-cell">{isAr ? 'دخول' : 'In'}</th>
                  <th className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide hidden sm:table-cell">{isAr ? 'خروج' : 'Out'}</th>
                  <th className="px-4 py-3 text-start text-xs font-semibold text-slate-500 uppercase tracking-wide">{isAr ? 'الحالة' : 'Status'}</th>
                  <th className="px-4 py-3 text-end text-xs font-semibold text-slate-500 uppercase tracking-wide">{isAr ? 'ساعات العمل' : 'Hours'}</th>
                  <th className="px-4 py-3 text-end text-xs font-semibold text-slate-500 uppercase tracking-wide">{isAr ? 'إجراء' : 'Action'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {records.map(rec => (
                  <tr key={rec.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-3.5 font-medium text-slate-900">{empName(rec.employeeId)}</td>
                    <td className="px-4 py-3.5 text-slate-600 tabular-nums">{rec.date}</td>
                    <td className="px-4 py-3.5 text-slate-600 tabular-nums hidden sm:table-cell">{fmtTime(rec.checkIn)}</td>
                    <td className="px-4 py-3.5 text-slate-600 tabular-nums hidden sm:table-cell">{fmtTime(rec.checkOut)}</td>
                    <td className="px-4 py-3.5">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${ATT_BADGE[rec.status] ?? 'bg-slate-100 text-slate-600'}`}>
                        {isAr ? (ATT_STATUS_AR[rec.status] ?? rec.status) : (ATT_STATUS_EN[rec.status] ?? rec.status)}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-end text-slate-500 tabular-nums">{rec.workMinutes == null ? (isAr ? 'غير محسوبة' : 'Not calculated') : fmtMins(rec.workMinutes)}</td>
                    <td className="px-4 py-3.5 text-end">
                      <button type="button" onClick={() => openEdit(rec)} className="inline-flex items-center gap-1 text-xs font-medium text-brand-600 hover:text-brand-800">
                        <Pencil size={13} />{isAr ? 'تعديل' : 'Edit'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
