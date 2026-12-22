'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@masarat/firebase';
import { apiFetch } from '@/lib/api-client';
import type { Booking } from '@/lib/schema';

export type BookingListItem = Booking & {
  invoiceId?: string | null;
  invoiceNumber?: string | null;
  invoiceStatus?: string | null;
  invoiceTotalHalalas?: number | null;
  invoicePaidHalalas?: number | null;
  invoiceCreditedHalalas?: number | null;
  hasInvoice?: boolean;
};

interface UseFirestoreBookingsOptions {
  enabled?: boolean;
  status?: string;
  type?: string;
  customTypeId?: string;
  pageSize?: number;
}

export interface BookingsState {
  bookings: BookingListItem[];
  loading: boolean;
  error: string | null;
  lastDoc: null;
  hasMore: boolean;
  loadNextPage: () => Promise<void>;
  loadingMore: boolean;
  refresh: () => void;
}

export function useFirestoreBookings(options: UseFirestoreBookingsOptions = {}): BookingsState {
  const { user } = useAuth();
  const [bookings, setBookings] = useState<BookingListItem[]>([]);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);
  const refreshRef = useRef(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (options.enabled === false) { setBookings([]); setError(null); setLoading(false); return; }
    if (!user?.agencyId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);

    const params = new URLSearchParams();
    if (options.status) params.set('status', options.status);
    if (options.type)   params.set('type',   options.type);

    if (options.customTypeId) params.set('customTypeId', options.customTypeId);
    if (options.pageSize) params.set('limit', String(options.pageSize));

    apiFetch<{ bookings: BookingListItem[] }>(`/api/bookings?${params}`)
      .then(data => {
        if (!cancelled) { setBookings(data.bookings); setError(null); }
      })
      .catch(e => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });

    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.agencyId, options.enabled, options.status, options.type, options.customTypeId, options.pageSize, tick]);

  const refresh = useCallback(() => setTick(t => t + 1), []);

  return {
    bookings: options.enabled === false ? [] : bookings,
    loading: options.enabled === false ? false : loading,
    error: options.enabled === false ? null : error,
    lastDoc: null, hasMore: false,
    loadNextPage: async () => {},
    loadingMore: false,
    refresh,
  };
}
