import { onDataChange, type Topic } from './data-refresh';

export function scheduleOptionalRefresh(load: (signal: AbortSignal) => Promise<boolean>, topics: Topic[]) {
  let controller: AbortController | null = null;
  let stopped = false, pending = false, lastAttempt = -Infinity, failures = 0;
  async function refresh(force: boolean) {
    if (stopped) return;
    if (document.hidden || !navigator.onLine) { if (force) pending = true; return; }
    if (controller) { if (force) pending = true; return; }
    if (!force && !pending && Date.now() - lastAttempt < Math.min(120000, 30000 * 2 ** failures)) return;
    pending = false; lastAttempt = Date.now();
    const current = new AbortController(); controller = current;
    try { const ok = await load(current.signal); failures = ok ? 0 : Math.min(2, failures + 1); if (!ok) pending = false; }
    catch { failures = Math.min(2, failures + 1); pending = false; }
    finally { controller = null; if (pending && !stopped) void refresh(true); }
  }
  const visible = () => { void refresh(false); };
  const online = () => { void refresh(true); };
  const unsubscribe = onDataChange(topics, () => { void refresh(true); }, { focus: false });
  window.addEventListener('focus', visible);
  window.addEventListener('online', online);
  document.addEventListener('visibilitychange', visible);
  void refresh(true);
  return () => {
    stopped = true; controller?.abort(); unsubscribe();
    window.removeEventListener('focus', visible); window.removeEventListener('online', online);
    document.removeEventListener('visibilitychange', visible);
  };
}
