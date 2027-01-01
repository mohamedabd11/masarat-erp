import { MetricInfo } from '@/components/ui/ReportDisclosure';
import { ReportTableRegion } from '@/components/ui/ReportTableRegion';
import type { BookingListItem, BookingSummary, BookingScopeKey } from '@/hooks/useFirestoreBookings';
import { formatCurrency } from '@/lib/utils';
export function BookingScopeDetails({isAr,summary,bookings,canViewPayments,canViewCustomers}:{isAr:boolean;summary:BookingSummary|null;bookings:BookingListItem[];canViewPayments:boolean;canViewCustomers:boolean}) {
  const fmt=isAr?'ar-SA':'en-SA';
  const labels:Record<BookingScopeKey,string>={linkedActive:isAr?'مرتبطة بعملاء نشطين':'Linked to active customers',linkedInactive:isAr?'مرتبطة بعملاء معطلين':'Linked to inactive customers',unlinked:isAr?'دون ارتباط بسجل عميل':'No linked customer record',cancelled:isAr?'ملغاة — مستبعدة من القيمة':'Cancelled — excluded from value'};
  return <MetricInfo isAr={isAr} label={isAr?'نطاق إجماليات الحجوزات':'Booking totals scope'}>
    <p>{isAr?'قيمة الحجوزات والمحصّل المعروضان يستبعدان الملغى، ويشملان الحجوزات المرتبطة وغير المرتبطة بعميل. المحصّل هنا يخص الحجوزات، وليس صافي تحصيل كل الفواتير. أعداد الحالات والإجماليات لكامل البحث والفترة ونوع الخدمة؛ تبويب الحالة يرشح الصفوف.':'Displayed booking value and collections exclude cancellations and include bookings with and without a customer record. Collections here belong to bookings, not all invoice collections. Status counts and totals cover the full search, period and service type; status tabs filter the rows.'}</p>
    <p>{isAr?'دليل العملاء يجمع حجوزات العملاء المطابقين لبحثه وحالة تفعيلهم عبر كامل الزمن. للمقارنة أزل مرشحات الفترة والخدمة والبحث، ثم قارن فئة العملاء النشطين؛ لا تفترض مساواة الإجماليين.':'The customer directory sums bookings of its matching customers and active status over all time. To compare, clear period, service and search filters, then compare the active-customer category; do not assume both totals are equal.'}</p>
    {canViewCustomers && summary?.scope && <>
      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">{(Object.keys(labels) as BookingScopeKey[]).map(key=><div key={key}><dt>{labels[key]} · {summary.scope![key].count}</dt><dd><bdi>{formatCurrency(summary.scope![key].valueHalalas,fmt)}</bdi></dd></div>)}</dl>
      <p>{isAr?'التفصيل للصفوف المحمّلة فقط؛ استخدم تحميل المزيد لإكمال القائمة. ملخص الفئات أعلاه لكامل النطاق.':'Details cover loaded rows only; use Load more to complete the list. The category summary above covers the whole scope.'}</p>
      <ReportTableRegion isAr={isAr} label={isAr?'تفصيل نطاق الحجوزات المحمّلة':'Loaded booking scope detail'}><table className="w-full text-start text-xs"><thead><tr>{[isAr?'الحجز':'Booking',isAr?'النطاق':'Scope',isAr?'القيمة':'Value',...(canViewPayments?[isAr?'محصّل الحجز':'Booking collections']:[])].map(label=><th key={label} className="p-2 text-start">{label}</th>)}</tr></thead><tbody>{bookings.map(b=><tr key={b.id} className="border-t border-surface-border"><td className="p-2"><bdi>{b.bookingNumber}</bdi></td><td className="p-2">{labels[b.status==='cancelled'?'cancelled':b.customerLinkState??'unlinked']}</td><td className="p-2"><bdi>{formatCurrency(b.totalPriceHalalas,fmt)}</bdi></td>{canViewPayments&&<td className="p-2"><bdi>{b.paidHalalas === undefined ? '—' : formatCurrency(b.paidHalalas,fmt)}</bdi></td>}</tr>)}</tbody></table></ReportTableRegion>
    </>}
  </MetricInfo>;
}
