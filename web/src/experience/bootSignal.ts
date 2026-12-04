/**
 * "The first screen is ready" — remembered, not just broadcast.
 *
 * The boot splash (main.tsx) waits for this. It used to be a window event,
 * but React runs a child's effects before its parent's, so <App/> announced
 * ready before the splash had started listening; the event was missed and the
 * splash covered the sign-in page (seen on other devices using /local-login).
 */
let ready = false;
const waiting = new Set<() => void>();

export function markAppReady(): void {
  if (ready) return;
  ready = true;
  for (const cb of waiting) cb();
  waiting.clear();
}

/** Calls `cb` now if ready already, otherwise once it is. Returns an unsubscribe. */
export function onAppReady(cb: () => void): () => void {
  if (ready) { cb(); return () => undefined; }
  waiting.add(cb);
  return () => { waiting.delete(cb); };
}
