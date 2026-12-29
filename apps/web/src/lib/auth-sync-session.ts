// Completion marker only: no token, user record, or authorization decision.
// Scoped to this JavaScript document. A full reload still checks the server.
let current: { identity: string; promise: Promise<void> } | null = null;

export function resetAuthSync() { current = null; }

export function syncAuthSession(
  identity: string,
  send: () => Promise<{ agencyCreated?: boolean; userCreated?: boolean }>,
  onCreated?: () => void,
) {
  if (current?.identity === identity) return current.promise;
  const entry = { identity, promise: Promise.resolve() };
  current = entry;
  entry.promise = Promise.resolve().then(send).then(result => {
    if (current === entry && (result.agencyCreated || result.userCreated)) onCreated?.();
    // Discard the response rather than keeping its user profile in the marker.
  }).catch(error => {
    if (current === entry) current = null;
    throw error;
  });
  return entry.promise;
}
