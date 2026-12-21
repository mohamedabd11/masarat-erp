'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@masarat/firebase';
import { BookingsClient } from '@/components/bookings/BookingsClient';
import { Spinner } from '@/components/ui/Spinner';
import { Button } from '@/components/ui/Button';
import { apiFetch } from '@/lib/api-client';

interface ServiceTypeMeta {
  nameAr: string;
  nameEn: string;
}

export default function CustomServicePage({
  params,
}: {
  params: { locale: string; type: string };
}) {
  const { locale, type } = params;
  const isAr = locale === 'ar';
  const { user } = useAuth();
  const [meta, setMeta] = useState<ServiceTypeMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    async function fetchMeta() {
      try {
        const data = await apiFetch<{ serviceType: ServiceTypeMeta }>(`/api/service-types/${encodeURIComponent(type)}`, { signal: controller.signal });
        if (!controller.signal.aborted) setMeta(data.serviceType);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void fetchMeta();
    return () => controller.abort();
  }, [user, type, reload]);

  if (loading) {
    return (
      <div className="flex justify-center py-24">
        <Spinner size="lg" />
      </div>
    );
  }
  if (failed) return <div role="alert" className="space-y-3 py-8 text-sm text-red-700">
    <p>{isAr ? 'تعذّر تحميل بيانات الخدمة' : 'Unable to load service details'}</p>
    <Button variant="outline" onClick={() => setReload(count => count + 1)}>{isAr ? 'إعادة المحاولة' : 'Retry'}</Button>
  </div>;

  const title = isAr ? meta?.nameAr : meta?.nameEn;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
        <p className="text-slate-500 text-sm mt-0.5">
          {isAr ? `إدارة طلبات ${title}` : `Manage ${title} orders`}
        </p>
      </div>
      <BookingsClient locale={locale} customTypeId={type} />
    </div>
  );
}
