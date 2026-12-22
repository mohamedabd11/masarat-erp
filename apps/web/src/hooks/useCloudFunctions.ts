'use client';

import { confirmDelivery, deliveryFetch } from '@/lib/confirm-delivery';
import { notifyDataChange } from '@/lib/data-refresh';

import { useState, useCallback, useRef } from 'react';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CreateInvoiceResponse {
  success: boolean;
  invoiceId: string;
  invoiceNumber: string;
  qrCodeData: string;
}

export interface ProcessPaymentResponse {
  recovered?: boolean;
  success: boolean;
  paymentId: string;
  receiptNumber: string;
  remainingDueHalalas: number;
  invoiceStatus: string;
  currentInvoice?: {
    type: string;
    status: string;
    totalHalalas: number;
    paidHalalas: number;
    creditedHalalas: number;
    cancelledHalalas: number;
  };
}

export interface ProcessRefundResponse {
  success: boolean;
  creditNoteId: string;
  refundAmountHalalas: number;
}

export interface ProcessPaymentRequest {
  bankAccountId?: string;
  bookingId?: string;
  invoiceId: string;
  agencyId: string;
  amountHalalas: number;
  paymentMethod: 'cash' | 'bank_transfer' | 'card' | 'online';
  reference?: string;
  notes?: string;
}

export interface ProcessRefundRequest {
  bankAccountId?: string;
  bookingId: string;
  invoiceId: string;
  agencyId: string;
  refundAmountHalalas: number;
  cancellationFeeHalalas: number;
  cancelledTotalHalalas?: number;
  expectedCancelledHalalas?: number;
  reason: string;
}

// ─── Auth token helper ────────────────────────────────────────────────────────

async function getAuthToken(): Promise<string> {
  const { getAuth } = await import('firebase/auth');
  const { getApp } = await import('@masarat/firebase');
  const user = getAuth(getApp()).currentUser;
  if (!user) throw new Error('يجب تسجيل الدخول أولاً');
  return user.getIdToken();
}

// ─── API call helpers ─────────────────────────────────────────────────────────

async function apiPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const token = await getAuthToken();
  const res = await deliveryFetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });
  const json = await res.json() as Record<string, unknown>;
  if (!res.ok) {
    throw new Error((json['error'] as string) ?? 'حدث خطأ غير متوقع');
  }
  await confirmDelivery(path, token, json);
  notifyDataChange(path, 'POST');
  return json as T;
}

function mapError(err: unknown): string {
  if (!(err instanceof Error)) return 'حدث خطأ غير متوقع';
  const msg = err.message;
  if (msg.includes('permission-denied') || msg.includes('Missing or insufficient')) {
    return 'ليس لديك صلاحية لهذا الإجراء';
  }
  if (msg.includes('not-found')) return 'العنصر المطلوب غير موجود';
  if (msg.includes('network') || msg.includes('unavailable') || msg.includes('fetch')) {
    return 'تعذّر الاتصال بالخادم، تحقق من الإنترنت';
  }
  return msg;
}

// ─── State type ───────────────────────────────────────────────────────────────

interface CallState<T> {
  loading: boolean;
  error: string | null;
  data: T | null;
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

export function useCreateInvoice() {
  const [state, setState] = useState<CallState<CreateInvoiceResponse>>({
    loading: false,
    error: null,
    data: null,
  });

  const attempt = useRef<{ agencyId: string; bookingId: string; key: string } | null>(null);
  const createInvoice = useCallback(
    async (bookingId: string, agencyId: string, _grandTotalHalalas?: number) => {
      setState({ loading: true, error: null, data: null });
      try {
        if (!attempt.current || attempt.current.bookingId !== bookingId || attempt.current.agencyId !== agencyId) {
          attempt.current = { agencyId, bookingId, key: crypto.randomUUID() };
        }
        const result = await apiPost<CreateInvoiceResponse>('/api/invoices/create', {
          bookingId,
          idempotencyKey: attempt.current.key,
        });
        setState({ loading: false, error: null, data: result });
        return result;
      } catch (err) {
        const message = mapError(err);
        setState({ loading: false, error: message, data: null });
        throw new Error(message);
      }
    },
    [],
  );

  const reset = useCallback(
    () => { attempt.current = null; setState({ loading: false, error: null, data: null }); },
    [],
  );

  return { ...state, createInvoice, reset };
}

export function useProcessPayment() {
  const [state, setState] = useState<CallState<ProcessPaymentResponse>>({
    loading: false,
    error: null,
    data: null,
  });

  // A lost response must not turn a retry into a second charge.
  const key = useRef<string | null>(null);
  const processPayment = useCallback(
    async (req: Omit<ProcessPaymentRequest, 'idempotencyKey'>) => {
      setState({ loading: true, error: null, data: null });
      try {
        key.current ??= crypto.randomUUID();
        const result = await apiPost<ProcessPaymentResponse>('/api/payments/record', {
          bankAccountId: req.bankAccountId,
          bookingId: req.bookingId,
          invoiceId: req.invoiceId,
          amountHalalas: req.amountHalalas,
          paymentMethod: req.paymentMethod,
          reference: req.reference,
          notes: req.notes,
          idempotencyKey: key.current,
        });
        key.current = null;
        setState({ loading: false, error: null, data: result });
        return result;
      } catch (err) {
        const message = mapError(err);
        setState({ loading: false, error: message, data: null });
        throw new Error(message);
      }
    },
    [],
  );

  const reset = useCallback(
    () => { key.current = null; setState({ loading: false, error: null, data: null }); },
    [],
  );

  return { ...state, processPayment, reset };
}

export function useProcessRefund() {
  const [state, setState] = useState<CallState<ProcessRefundResponse>>({
    loading: false,
    error: null,
    data: null,
  });
  // Keep one key for the whole logical refund attempt. If the server commits
  // but the response is lost, pressing retry must replay the same result rather
  // than issuing a second partial refund with a fresh key.
  const idempotencyKeyRef = useRef<string | null>(null);

  const processRefund = useCallback(
    async (req: Omit<ProcessRefundRequest, 'idempotencyKey'>) => {
      setState({ loading: true, error: null, data: null });
      try {
        idempotencyKeyRef.current ??= crypto.randomUUID();
        const result = await apiPost<ProcessRefundResponse>('/api/refunds/process', {
          bankAccountId: req.bankAccountId,
          bookingId: req.bookingId,
          originalInvoiceId: req.invoiceId,
          refundAmountHalalas: req.refundAmountHalalas,
          cancellationFeeHalalas: req.cancellationFeeHalalas,
          cancelledTotalHalalas: req.cancelledTotalHalalas,
          expectedCancelledHalalas: req.expectedCancelledHalalas,
          reason: req.reason,
          idempotencyKey: idempotencyKeyRef.current,
        });
        // A confirmed response completes this logical attempt. A future refund
        // from the same mounted UI receives a new key.
        idempotencyKeyRef.current = null;
        setState({ loading: false, error: null, data: result });
        return result;
      } catch (err) {
        const message = mapError(err);
        setState({ loading: false, error: message, data: null });
        throw new Error(message);
      }
    },
    [],
  );

  const reset = useCallback(
    () => setState({ loading: false, error: null, data: null }),
    [],
  );

  return { ...state, processRefund, reset };
}
