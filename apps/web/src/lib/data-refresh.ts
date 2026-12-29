export type Topic = 'finance' | 'service-types' | 'receipts' | 'settings' | 'hr';

const CHANGE = 'masarat:data-changed';

export function onDataChange(topic: Topic | Topic[], refresh: () => void, { focus = true }: { focus?: boolean } = {}) {
  function changed(event: Event) {
    const requested = Array.isArray(topic) ? topic : [topic];
    if (requested.some(item => (event as CustomEvent<Topic[]>).detail?.includes(item))) refresh();
  }
  window.addEventListener(CHANGE, changed);
  if (focus) window.addEventListener('focus', refresh);
  return () => {
    window.removeEventListener(CHANGE, changed);
    if (focus) window.removeEventListener('focus', refresh);
  };
}

export function notifyDataChange(path: string, method?: string) {
  if (typeof window === 'undefined' || !method || ['GET', 'HEAD'].includes(method.toUpperCase())) return;
  const pathname = path.split('?')[0];
  const topics: Topic[] = [];
  if (/^\/api\/service-types(?:\/|$)/.test(pathname)) topics.push('service-types');
  if (pathname === '/api/settings') topics.push('settings');
  if (/^\/api\/(invoices|payments|receipts|refunds|cheques|supplier-payments|banking|accounting|bsp)(?:\/|$)/.test(pathname)) topics.push('finance', 'receipts');
  if (/^\/api\/(employees|salary-payments|departments|leave-requests)(?:\/|$)/.test(pathname)) topics.push('hr', 'finance');
  if (topics.length) window.dispatchEvent(new CustomEvent(CHANGE, { detail: topics }));
}
