import { useCallback, useEffect, useRef, useState } from "react";
import { api, getToken } from "./api";

/** Fetch with cancellation, stable deps and local-storage response caching. */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[], options: {
  cacheKey?: string; cacheTtlMs?: number;
} = {}) {
  const [data, setData] = useState<T | null>(() => {
    if (!options.cacheKey) return null;
    try {
      const raw = localStorage.getItem(`currentrms.cache.${options.cacheKey}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { at: number; data: T };
      if (Date.now() - parsed.at <= (options.cacheTtlMs ?? 60_000)) return parsed.data;
    } catch { /* ignore corrupt cache */ }
    return null;
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    let active = true;
    // Keep showing existing data while refreshing — only show a skeleton on
    // the very first load. This prevents flicker on periodic refreshes.
    setLoading(dataRef.current == null);
    setError(null);
    loaderRef.current()
      .then((result) => {
        if (!active) return;
        setData(result);
        if (options.cacheKey) {
          try {
            localStorage.setItem(`currentrms.cache.${options.cacheKey}`,
              JSON.stringify({ at: Date.now(), data: result }));
          } catch { /* storage full / disabled */ }
        }
      })
      .catch((e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce, options.cacheKey, options.cacheTtlMs]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const invalidate = useCallback(() => {
    if (options.cacheKey) localStorage.removeItem(`currentrms.cache.${options.cacheKey}`);
    reload();
  }, [options.cacheKey, reload]);
  return { data, error, loading, reload, invalidate };
}

/** Authentication state shared across components without prop drilling. */
let sessionToken: string | null = null;
export function currentToken(): string | null { return sessionToken ?? getToken(); }
export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

/** Observe an element and call back once when it enters the viewport. */
export function useInView<T extends HTMLElement>(rootMargin = "200px") {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { rootMargin });
    observer.observe(node);
    return () => observer.disconnect();
  }, [rootMargin]);
  return { ref, visible };
}

/** Read a persisted UI preference with a setter that writes through. */
export function usePreference<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(`currentrms.${key}`);
      return raw === null ? initial : JSON.parse(raw) as T;
    } catch { return initial; }
  });
  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      try { localStorage.setItem(`currentrms.${key}`, JSON.stringify(resolved)); } catch { /* ignore */ }
      return resolved;
    });
  }, [key]);
  return [value, set] as const;
}

/** Debounce a fast-changing value (search boxes, filters). */
export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

/** Announce a message to screen readers without moving focus. */
export function announce(message: string): void {
  const el = document.getElementById("sr-announcer") ?? (() => {
    const node = document.createElement("div");
    node.id = "sr-announcer";
    node.className = "sr-only";
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    document.body.appendChild(node);
    return node;
  })();
  el.textContent = message;
}

/** Fetch with an AbortSignal and automatic JSON parsing (for lazy sub-resources). */
export function useApiResource<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  useEffect(() => {
    if (!path) { setData(null); setLoading(false); return; }
    let active = true;
    setLoading(true);
    api<T>(path)
      .then((r) => { if (active) setData(r); })
      .catch((e: unknown) => { if (active) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path]);
  return { data, error, loading };
}
