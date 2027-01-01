export function roleCanWrite(role: string | undefined | null): boolean {
  return ['owner', 'admin', 'manager', 'accountant', 'staff', 'agent'].includes(role ?? '');
}
