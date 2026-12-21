type Topic = 'finance' | 'service-types' | 'receipts' | 'settings';

const CHANGE = 'masarat:data-changed';

export function onDataChange(topic: Topic, refresh: () => void) {
  function changed(event: Event) {
    if ((event as CustomEvent<Topic[]>).detail?.includes(topic)) refresh();
  }
  window.addEventListener(CHANGE, changed);
  window.addEventListener('focus', refresh);
  return () => {
    window.removeEventListener(CHANGE, changed);
    window.removeEventListener('focus', refresh);
  };
}

export function notifyDataChange(path: string, method?: string) {
  if (typeof window === 'undefined' || !method || ['GET', 'HEAD'].includes(method.toUpperCase())) return;
  const pathname = path.split('?')[0];
  const topics: Topic[] = [];
  if (/^\/api\/service-types(?:\/|$)/.test(pathname)) topics.push('service-types');
  if (pathname === '/api/settings') topics.push('settings');
  if (/^\/api\/(invoices|payments|receipts|refunds|cheques)(?:\/|$)/.test(pathname)) topics.push('finance', 'receipts');
  if (topics.length) window.dispatchEvent(new CustomEvent(CHANGE, { detail: topics }));
}
