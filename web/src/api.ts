/** Thin fetch wrapper for the local API. No Current RMS credentials are sent. */
const BASE = import.meta.env.VITE_API_BASE_URL || "/api";

export interface AuthUser {
  id: number; email: string; name: string | null; avatarUrl: string | null;
  provider: string; role: "super_admin" | "admin" | "viewer"; status: string;
  customRoleId: number | null;
  /** Effective permissions (custom role or built-in). Server-enforced; UI hints only. */
  permissions?: {
    valueVisibility: boolean; quotationVisibility: boolean;
    productGroupIds: number[] | null; manageRules: boolean;
    salesAccess?: boolean;
  };
}

/** May open the Sales module (needs value permission too; mirrors the server's canSeeSales). */
export const canSeeSales = (u?: AuthUser | null): boolean =>
  u?.role === "super_admin" || (Boolean(u?.permissions?.salesAccess) && Boolean(u?.permissions?.valueVisibility));

/** May trigger syncs, run rules and delete notifications. */
export const canManage = (u?: AuthUser | null): boolean =>
  u?.role === "super_admin" || Boolean(u?.permissions?.manageRules);
/** May see monetary values. */
export const canSeeValues = (u?: AuthUser | null): boolean =>
  u?.role === "super_admin" || Boolean(u?.permissions?.valueVisibility);

const TOKEN_KEY = "currentrms.token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string | null) => {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
};

/**
 * Clerk session tokens live ~60 s, so a token saved once at sign-in expires
 * within a minute and every later request got 401 (→ sudden sign-out). When
 * signed in with Clerk, ClerkGate registers Clerk's getToken here: it returns
 * the cached token and refreshes it before expiry. Local sign-in has no provider
 * and keeps using its long-lived stored token.
 */
type TokenProvider = (opts?: { skipCache?: boolean }) => Promise<string | null>;
let tokenProvider: TokenProvider | null = null;
export function setTokenProvider(provider: TokenProvider | null): void { tokenProvider = provider; }

async function currentToken(skipCache = false): Promise<string | null> {
  if (!tokenProvider) return getToken();
  try {
    const fresh = await tokenProvider(skipCache ? { skipCache: true } : undefined);
    if (fresh) setToken(fresh); // keep storage in sync for code that reads it directly
    return fresh;
  } catch {
    return getToken();
  }
}

export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const send = (token: string | null) => fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  let res = await send(await currentToken());
  // One retry with a forced-fresh token before treating the session as over
  // (covers a token that expired between fetching it and the server checking it).
  if (res.status === 401 && tokenProvider && !path.startsWith("/auth/")) {
    res = await send(await currentToken(true));
  }
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = text; }
  }
  if (res.status === 401 && !path.startsWith("/auth/")) {
    setToken(null);
    window.dispatchEvent(new Event("auth:expired"));
  }
  if (!res.ok) {
    const message =
      body && typeof body === "object" && "error" in body
        ? String((body as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return body as T;
}

export const post = <T = unknown>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
export const put = <T = unknown>(path: string, body?: unknown) =>
  api<T>(path, { method: "PUT", body: body === undefined ? undefined : JSON.stringify(body) });
export const del = <T = unknown>(path: string) => api<T>(path, { method: "DELETE" });
