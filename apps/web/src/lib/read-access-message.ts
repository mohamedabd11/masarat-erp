export function readAccessMessage(status: number, isAr: boolean): string | undefined {
  if (status === 401) return isAr ? 'يرجى تسجيل الدخول مجددًا.' : 'Please sign in again.';
  if (status === 403 || status === 404) return isAr ? 'المستند غير متاح لهذا الحساب.' : 'This document is unavailable for this account.';
  return undefined;
}
