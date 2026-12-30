'use client';

import { confirmDelivery, deliveryFetch } from '@/lib/confirm-delivery';

import { AGENCY_BLOCKED_MESSAGE, FEATURE_REVOKED_MESSAGE } from './subscription-state';
import { REPORT_DENIED, denialScope } from './report-session';
import { notifyDataChange } from './data-refresh';
import { getAuth } from 'firebase/auth';
import { readAccessMessage } from './read-access-message';

async function getToken(forceRefresh = false): Promise<string | undefined> {
  try {
    const { getApp } = await import('@masarat/firebase');
    return (await getAuth(getApp()).currentUser?.getIdToken(forceRefresh)) ?? undefined;
  } catch {
    return undefined;
  }
}

function buildHeaders(token: string | undefined, extra?: HeadersInit): HeadersInit {
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extra ?? {}),
  };
}

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const token = await getToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await deliveryFetch(path, { method: 'POST', body: formData, headers });

  if (res.status === 401) {
    const fresh = await getToken(true);
    if (fresh && fresh !== token) {
      const retry = await fetch(path, {
        method: 'POST',
        body:   formData,
        headers: { Authorization: `Bearer ${fresh}` },
      });
      if (!retry.ok) {
        const body = await retry.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error ?? retry.statusText);
      }
      return retry.json() as Promise<T>;
    }
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error ?? res.statusText);
  }
  return res.json() as Promise<T>;
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Authenticate through the application before downloading private attachment bytes. */
export async function apiDownload(path: string, filename: string): Promise<void> {
  let token = await getToken();
  const send = () => fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: 'no-store' });
  let response = await send();
  if (response.status === 401) { token = await getToken(true); response = await send(); }
  if (!response.ok) {
    const error = await response.json().catch(() => ({})) as { error?: string };
    throw new ApiError(error.error ?? response.statusText, response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await getToken();
  const send = (value: string | undefined) => deliveryFetch(path, {
    ...options,
    headers: buildHeaders(value, options.headers),
  });
  let res = await send(token);
  let used = token;
  if (res.status === 401) {
    const fresh = await getToken(true);
    if (fresh && fresh !== token) {
      used = fresh;
      res = await send(fresh);
    }
  }

  if (!res.ok) {
    const scope = denialScope(path, res.status);
    if (scope && typeof window !== 'undefined' && used && used === await getToken() && !options.signal?.aborted) {
      window.dispatchEvent(new CustomEvent(REPORT_DENIED, { detail: scope }));
    }
    const body = await res.json().catch(() => ({})) as { error?: string; code?: string };
    if (res.status === 403 && [AGENCY_BLOCKED_MESSAGE, FEATURE_REVOKED_MESSAGE].includes(body.error ?? '') &&
        !/^\/api\/(settings|agencies\/my-features|auth\/account-status)(?:[?\/]|$)/.test(path)) notifyDataChange('/api/settings', 'PATCH');
    const accessMessage = (!options.method || options.method === 'GET') && typeof document !== 'undefined'
      ? readAccessMessage(res.status, document.documentElement.lang.startsWith('ar')) : undefined;
    throw new ApiError(accessMessage || body.error || res.statusText, res.status, body.code);
  }
  const result = await res.json() as T;
  if (options.method === 'POST') await confirmDelivery(path, used, result);
  notifyDataChange(path, options.method);
  return result;
}
