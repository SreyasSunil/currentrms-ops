/**
 * Error types for the Current RMS integration layer.
 *
 * Keeping these separate from transport concerns lets the sync engine and the
 * API routes branch on `kind` without string-matching messages.
 */

export type CrmErrorKind =
  | "auth" // 401 — bad/missing credentials
  | "forbidden" // 403 — credentials valid, no access to resource
  | "not_found" // 404
  | "validation" // 422
  | "rate_limit" // 429
  | "server" // 5xx
  | "network" // DNS/TCP/TLS failure
  | "timeout"
  | "malformed" // response was not usable JSON
  | "unknown";

export class CrmApiError extends Error {
  readonly kind: CrmErrorKind;
  readonly status: number | null;
  readonly endpoint: string;
  readonly method: string;
  readonly body: unknown;
  /** When the rate limiter says we may retry, in epoch ms. */
  readonly retryAt: number | null;

  constructor(init: {
    kind: CrmErrorKind;
    message: string;
    endpoint: string;
    method: string;
    status?: number | null;
    body?: unknown;
    retryAt?: number | null;
  }) {
    super(init.message);
    this.name = "CrmApiError";
    this.kind = init.kind;
    this.status = init.status ?? null;
    this.endpoint = init.endpoint;
    this.method = init.method;
    this.body = init.body ?? null;
    this.retryAt = init.retryAt ?? null;
  }

  /** Whether retrying the same request could plausibly succeed. */
  get retryable(): boolean {
    return (
      this.kind === "rate_limit" ||
      this.kind === "server" ||
      this.kind === "network" ||
      this.kind === "timeout"
    );
  }

  toJSON() {
    return {
      name: this.name,
      kind: this.kind,
      status: this.status,
      endpoint: this.endpoint,
      method: this.method,
      message: this.message,
    };
  }
}

export function classifyStatus(status: number): CrmErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 422) return "validation";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server";
  return "unknown";
}

/** Extract a readable message from an Current RMS error body. */
export function messageFromBody(body: unknown, fallback: string): string {
  if (body == null) return fallback;
  if (typeof body === "string") return body.slice(0, 500) || fallback;
  if (typeof body === "object") {
    const o = body as Record<string, unknown>;
    const direct = o.error ?? o.errors ?? o.message;
    if (typeof direct === "string") return direct.slice(0, 500);
    if (Array.isArray(direct)) return direct.join("; ").slice(0, 500);
    if (direct && typeof direct === "object") {
      // Rails-style { errors: { field: ["msg"] } }
      const parts: string[] = [];
      for (const [k, v] of Object.entries(direct as Record<string, unknown>)) {
        parts.push(`${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`);
      }
      if (parts.length) return parts.join("; ").slice(0, 500);
    }
  }
  return fallback;
}
