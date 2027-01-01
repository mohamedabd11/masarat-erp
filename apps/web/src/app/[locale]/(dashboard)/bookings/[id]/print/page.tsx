'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Printer } from 'lucide-react';
import { useAuth } from '@masarat/firebase';
import { Button } from '@/components/ui/Button';
import { AgencyLogo } from '@/components/ui/AgencyLogo';
import { BookingStatusBadge } from '@/components/ui/StatusBadge';
import { apiFetch } from '@/lib/api-client';
import { bookingSaleAmounts, bookingServiceName, bookingDetailValue } from '@/lib/booking-voucher';
import { formatCurrency, formatDate } from '@/lib/utils';

interface VoucherBooking {
  bookingNumber: string;
  customerName: { ar: string; en: string };
  serviceType: string;
  customTypeName: string | null;
  status: string;
  createdAt: string;
  currency: string;
  supplierRef: string | null;
  totalPriceHalalas: number;
  pricing: { vatAmount: number };
  details: Record<string, unknown> | null;
}

interface VoucherPassenger { id: string; nameAr: string; nameEn: string | null }
interface VoucherAgency { nameAr: string; nameEn: string | null; logoUrl?: string }

export default function PrintBookingPage({ params }: { params: { locale: string; id: string } }) {
  const { id, locale } = params;
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const [voucher, setVoucher] = useState<{ id: string; booking: VoucherBooking; passengers: VoucherPassenger[]; agency: VoucherAgency } | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' as const };
    setError(false);
    Promise.all([
      apiFetch<{ booking: VoucherBooking }>(`/api/bookings/${encodeURIComponent(id)}`, options),
      apiFetch<{ passengers: VoucherPassenger[] }>(`/api/bookings/${encodeURIComponent(id)}/passengers`, options),
      apiFetch<{ agency: VoucherAgency }>('/api/settings?view=document', options),
    ]).then(([{ booking }, { passengers }, { agency }]) => {
      if (!controller.signal.aborted) setVoucher({ id, booking, passengers, agency });
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [id, retry, user]);

  const document = voucher?.id === id ? voucher : null;
  const booking = document?.booking;
  const agencyName = document ? (isAr ? document.agency.nameAr : document.agency.nameEn || document.agency.nameAr) : '';
  const details = booking?.details ?? {};
  const date = (value: unknown) => typeof value === 'string' ? formatDate(value, locale) : '';
  const fields = booking ? [
    [isAr ? 'العميل' : 'Customer', isAr ? booking.customerName.ar : booking.customerName.en || booking.customerName.ar],
    [isAr ? 'الخدمة' : 'Service', bookingServiceName(booking, isAr)],
    [isAr ? 'تاريخ الحجز' : 'Booking date', date(booking.createdAt)],
    [isAr ? 'الوجهة' : 'Destination', details.destination ?? details.hotelDestination ?? details.toCity],
    [isAr ? 'الفندق' : 'Hotel', details.hotelName],
    [isAr ? 'تاريخ المغادرة' : 'Departure date', date(details.departureDate ?? details.travelDate)],
    [isAr ? 'تاريخ العودة' : 'Return date', date(details.returnDate)],
    [isAr ? 'تسجيل الوصول' : 'Check-in', date(details.hotelCheckIn ?? details.checkIn)],
    [isAr ? 'تسجيل المغادرة' : 'Check-out', date(details.hotelCheckOut ?? details.checkOut)],
    [isAr ? 'نوع الغرفة' : 'Room type', bookingDetailValue('roomType', details.roomType, isAr)],
    [isAr ? 'الوجبات' : 'Board', bookingDetailValue('boardType', details.boardType, isAr)],
    [isAr ? 'من' : 'From', details.fromCity],
    [isAr ? 'إلى' : 'To', details.toCity],
    [isAr ? 'شركة الطيران' : 'Airline', details.airline],
    [isAr ? 'درجة السفر' : 'Flight class', bookingDetailValue('flightClass', details.flightClass, isAr)],
    ['PNR', details.pnr],
    [isAr ? 'المرجع' : 'Reference', booking.supplierRef],
  ] : [];
  const totals = booking && bookingSaleAmounts(booking);

  return <div className="mx-auto max-w-3xl space-y-4 print:max-w-none" dir={isAr ? 'rtl' : 'ltr'}>
    <div className="flex flex-wrap items-center gap-3 print:hidden">
      <Link href={`/${locale}/bookings/${encodeURIComponent(id)}`} className="text-sm font-medium text-brand-700 underline">
        {isAr ? 'العودة إلى الحجز' : 'Back to booking'}
      </Link>
      <Button type="button" className="ms-auto" disabled={!booking || !agencyName || error} onClick={() => window.print()}>
        <Printer size={16} />{isAr ? 'طباعة أو حفظ PDF' : 'Print or save PDF'}
      </Button>
    </div>
    {error ? <div role="alert" className="space-y-3 text-sm text-red-700">
      <p>{isAr ? 'تعذّر تحميل سند الحجز.' : 'Could not load the booking voucher.'}</p>
      <Button variant="outline" onClick={() => setRetry(value => value + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
    </div> : !booking || !totals || !document ? <p role="status">{isAr ? 'جارٍ تحميل سند الحجز…' : 'Loading booking voucher…'}</p> : (
      <article className="space-y-6 rounded-xl border bg-white p-5 text-black sm:p-8 print:rounded-none print:border-0">
        <header className="flex items-start justify-between gap-4 border-b border-slate-300 pb-4">
          <div className="space-y-1">
            <p>{agencyName}</p>
            <h1 className="text-2xl font-bold">{isAr ? 'سند الحجز' : 'Booking voucher'} <bdi dir="ltr">{booking.bookingNumber}</bdi></h1>
            <BookingStatusBadge status={booking.status} locale={locale} />
          </div>
          <AgencyLogo logoUrl={document.agency.logoUrl} name={agencyName} />
        </header>
        <dl className="grid grid-cols-2 gap-4">
          {fields.map(([label, value]) => typeof value === 'string' && value ? (
            <div key={label as string}><dt className="font-semibold">{label as string}</dt><dd className="break-words">{value}</dd></div>
          ) : null)}
        </dl>
        {document.passengers.length > 0 && <section>
          <h2 className="font-semibold">{isAr ? 'المسافرون' : 'Travelers'}</h2>
          <ul className="list-disc ps-6">
            {document.passengers.map(passenger => <li key={passenger.id}>{isAr ? passenger.nameAr : passenger.nameEn || passenger.nameAr}</li>)}
          </ul>
        </section>}
        <dl className="space-y-2 border-y border-slate-300 py-4 print:break-inside-avoid">
          {([
            [isAr ? 'سعر البيع قبل الضريبة' : 'Selling price before VAT', totals.sellingHalalas],
            [isAr ? 'ضريبة القيمة المضافة' : 'VAT', totals.vatHalalas],
            [isAr ? 'الإجمالي' : 'Total', totals.totalHalalas],
          ] as const).map(([label, amount]) => <div key={label} className="flex justify-between gap-2">
            <dt>{label}</dt><dd><bdi>{formatCurrency(amount, locale)} {booking.currency}</bdi></dd>
          </div>)}
        </dl>
      </article>
    )}
  </div>;
}
