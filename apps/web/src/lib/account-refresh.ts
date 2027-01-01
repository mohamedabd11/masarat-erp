import { onDataChange } from './data-refresh';

// One in-flight check per provider, no private cross-tab cache. Keep the existing
// 30s active-tab authorization refresh; back off only after failures.
export function scheduleAccountRefresh(load: (signal: AbortSignal, initial: boolean) => Promise<boolean | undefined>) {
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false, pending = false, initial = true, failures = 0;
  let lastCheck = -Infinity;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { void refresh(false); }, Math.min(120_000, 30_000 * 2 ** failures));
  };
  async function refresh(force: boolean, offlineEvent = false) {
    if (stopped) return;
    if (!initial && (document.hidden || (!navigator.onLine && !offlineEvent))) { schedule(); return; }
    if (controller) { if (force) pending = true; return; }
    if (!force && Date.now() - lastCheck < 5_000) { schedule(); return; }
    controller = new AbortController();
    const current = controller;
    lastCheck = Date.now();
    try {
      const ok = await load(current.signal, initial);
      failures = ok ? 0 : Math.min(2, failures + 1);
    } catch { failures = Math.min(2, failures + 1); }
    finally {
      initial = false;
      controller = null;
      if (!stopped) {
        if (pending) { pending = false; void refresh(true); }
        else schedule();
      }
    }
  }
  const visible = () => { if (!document.hidden) void refresh(false); };
  const online = () => { void refresh(true); };
  const offline = () => { void refresh(true, true); };
  const unsubscribe = onDataChange('settings', () => { void refresh(true); }, { focus: false });
  document.addEventListener('visibilitychange', visible);
  window.addEventListener('focus', visible);
  window.addEventListener('online', online);
  window.addEventListener('offline', offline);
  void refresh(true);
  return () => {
    stopped = true;
    clearTimeout(timer);
    controller?.abort();
    unsubscribe();
    document.removeEventListener('visibilitychange', visible);
    window.removeEventListener('focus', visible);
    window.removeEventListener('online', online);
    window.removeEventListener('offline', offline);
  };
}
