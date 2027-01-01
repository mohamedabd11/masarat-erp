/** Retry a failed read once; permission failures and aborts are never retried. */
export async function retryRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  try { const result = await read(); signal?.throwIfAborted(); return result; } catch (error) {
    signal?.throwIfAborted();
    const status = (error as { status?: number })?.status;
    if (signal?.aborted || (error as { name?: string })?.name === 'AbortError' ||
        !(error instanceof TypeError || [500, 502, 503, 504].includes(status ?? 0))) throw error;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, 250);
      function abort() { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }
      signal?.addEventListener('abort', abort, { once: true });
    });
    signal?.throwIfAborted();
    return read();
  }
}
