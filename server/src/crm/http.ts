/**
 * Low-level HTTP transport for Current RMS.
 *
 * Responsibilities:
 *   - attach credentials (never logged, never returned to callers)
 *   - enforce the documented rate limits:
 *       * 5 concurrent requests
 *       * ~60 requests per 60 seconds
 *   - retry transient failures with exponential backoff + jitter
 *   - honour `X-RateLimit-Reset` when the API returns 429
 *
 * Read-only by design: this module exposes `get()` only. There is no POST /
 * PUT / PATCH / DELETE helper anywhere in this codebase, which is how the
 * "read-only with respect to Current RMS" guarantee is enforced structurally
 * rather than by a runtime flag that could be misconfigured.
 */
import { CrmApiError, classifyStatus, messageFromBody } from "./errors.js";

export interface HttpClientOptions {
  baseUrl: string;
  subdomain: string;
  apiKey: string;
  /** Document timezone header value, if configured. */
  timeZone?: string;
  /** Max requests in flight at once (Current RMS documents 5). */
  maxConcurrent?: number;
  /** Max requests in any rolling 60s window (Current RMS documents 60). */
  maxPerMinute?: number;
  /** Per-request timeout in ms. */
  timeoutMs?: number;
  /** Max attempts per logical request (including the first). */
  maxAttempts?: number;
  /** Base backoff in ms; doubles each attempt. */
  baseDelayMs?: number;
  /** Upper bound for a single backoff delay. */
  maxDelayMs?: number;
  /** Injectable for tests. */
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Injectable clock for tests (rate-limiter window maths). */
  nowImpl?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; reason: string }) => void;
}

export interface RequestOptions {
  /** Query string values. Arrays are serialised as repeated `key[]=` params. */
  query?: Record<string, unknown>;
  /** Abort signal from the caller (e.g. an HTTP route closing). */
  signal?: AbortSignal;
}

const DEFAULTS = {
  maxConcurrent: 5,
  maxPerMinute: 60,
  timeoutMs: 30_000,
  maxAttempts: 4,
  baseDelayMs: 500,
  maxDelayMs: 15_000,
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Rolling one-minute rate limiter.
 *
 * Records request start times and, when the window is full, blocks until the
 * oldest slot ages out. This keeps us under the documented 60/min without
 * hammering the API after a 429.
 */
class RateLimiter {
  private readonly stamps: number[] = [];
  private readonly max: number;
  private readonly windowMs = 60_000;
  private readonly now: () => number;

  constructor(max: number, now: () => number = Date.now) {
    this.max = Math.max(1, max);
    this.now = now;
  }

  /** Wait until a slot is available, then claim it. */
  async acquire(sleep: (ms: number) => Promise<void>): Promise<void> {
    for (;;) {
      const now = this.now();
      // Drop stamps outside the window.
      while (this.stamps.length && now - this.stamps[0] >= this.windowMs) {
        this.stamps.shift();
      }
      if (this.stamps.length < this.max) {
        this.stamps.push(now);
        return;
      }
      const waitMs = this.stamps[0] + this.windowMs - now + 5;
      await sleep(Math.max(10, waitMs));
    }
  }

  /** Called after a 429 so we do not immediately re-offend. */
  backoff(untilMs: number, sleep: (ms: number) => Promise<void>): Promise<void> {
    const wait = untilMs - this.now();
    if (wait > 0) this.stamps.push(untilMs);
    return sleep(Math.max(0, wait));
  }
}

/** Simple counting semaphore. */
class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  constructor(private readonly limit: number) {}

  async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
  }

  release(): void {
    this.active--;
    const next = this.queue.shift();
    if (next) next();
  }
}

/** Flatten nested params into Ransack-friendly query pairs. */
export function buildQueryString(query: Record<string, unknown> | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  const walk = (key: string, value: unknown): void => {
    if (value === undefined || value === null || value === "") return;
    if (Array.isArray(value)) {
      for (const v of value) walk(`${key}[]`, v);
      return;
    }
    if (typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        walk(key ? `${key}[${k}]` : k, v);
      }
      return;
    }
    if (typeof value === "boolean") {
      params.append(key, value ? "true" : "false");
      return;
    }
    params.append(key, String(value));
  };
  for (const [k, v] of Object.entries(query)) walk(k, v);
  const s = params.toString();
  return s ? `?${s}` : "";
}

export class CrmHttpClient {
  private readonly opts: Required<
    Omit<HttpClientOptions, "fetchImpl" | "sleepImpl" | "onRetry" | "timeZone" | "nowImpl">
  > &
    Pick<HttpClientOptions, "timeZone" | "onRetry">;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly limiter: RateLimiter;
  private readonly semaphore: Semaphore;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: HttpClientOptions) {
    this.opts = { ...DEFAULTS, ...options };
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleepImpl ?? defaultSleep;
    this.now = options.nowImpl ?? Date.now;
    this.limiter = new RateLimiter(this.opts.maxPerMinute, this.now);
    this.semaphore = new Semaphore(this.opts.maxConcurrent);

    if (!options.subdomain || !options.apiKey) {
      throw new Error("Current RMS credentials are missing (subdomain / API key).");
    }

    // Credentials live only here — they are never logged or serialised.
    this.defaultHeaders = {
      "X-SUBDOMAIN": options.subdomain,
      "X-AUTH-TOKEN": options.apiKey,
      Accept: "application/json",
      "User-Agent": "currentrms-ops/0.1 (read-only monitoring dashboard)",
    };
    if (options.timeZone) this.defaultHeaders["X-TIME-ZONE"] = options.timeZone;
  }

  /** GET a path relative to the base URL and return parsed JSON. */
  async get<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
    const url = `${this.opts.baseUrl.replace(/\/$/, "")}${path}${buildQueryString(
      options.query,
    )}`;
    // The path (never the headers) is what we log.
    const safeTarget = `${path}${buildQueryString(options.query)}`;

    let attempt = 0;
    let lastError: CrmApiError | null = null;

    while (attempt < this.opts.maxAttempts) {
      attempt++;
      await this.semaphore.acquire();
      await this.limiter.acquire(this.sleep);
      try {
        return await this.once<T>(url, safeTarget, options.signal);
      } catch (err) {
        const crmErr = err instanceof CrmApiError ? err : null;
        lastError = crmErr;
        if (!crmErr || !crmErr.retryable || attempt >= this.opts.maxAttempts) throw err;
        const delay = await this.backoffFor(attempt, crmErr);
        this.opts.onRetry?.({
          attempt,
          delayMs: delay,
          reason: crmErr.kind,
        });
        await this.sleep(delay);
      } finally {
        this.semaphore.release();
      }
    }
    /* c8 ignore next */
    throw lastError ?? new CrmApiError({
      kind: "unknown",
      message: "Request failed without a captured error.",
      endpoint: safeTarget,
      method: "GET",
    });
  }

  /** Single attempt: performs the request and maps failures to CrmApiError. */
  private async once<T>(
    url: string,
    safeTarget: string,
    signal?: AbortSignal,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "GET",
        headers: this.defaultHeaders,
        signal: combined,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw new CrmApiError({
          kind: "timeout",
          message: "Request cancelled by caller.",
          endpoint: safeTarget,
          method: "GET",
        });
      }
      const isTimeout = (err as Error)?.name === "TimeoutError";
      throw new CrmApiError({
        kind: isTimeout ? "timeout" : "network",
        message: isTimeout
          ? `Request timed out after ${this.opts.timeoutMs}ms.`
          : `Network error: ${(err as Error)?.message ?? String(err)}`,
        endpoint: safeTarget,
        method: "GET",
      });
    }

    if (res.status === 204) return undefined as T;

    const text = await res.text().catch(() => "");
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }

    if (res.ok) {
      if (typeof body === "string" && text) {
        throw new CrmApiError({
          kind: "malformed",
          message: "Expected JSON but received a non-JSON response.",
          endpoint: safeTarget,
          method: "GET",
          status: res.status,
          body: text.slice(0, 500),
        });
      }
      return (body ?? {}) as T;
    }

    const kind = classifyStatus(res.status);
    const retryAt = parseRetryAt(res.headers);

    if (kind === "rate_limit") {
      // Per Current RMS guidance: do not immediately re-send.
      if (retryAt) await this.limiter.backoff(retryAt, this.sleep);
    }

    throw new CrmApiError({
      kind,
      status: res.status,
      endpoint: safeTarget,
      method: "GET",
      body,
      retryAt,
      message:
        kind === "rate_limit"
          ? "Rate limited by Current RMS (60 requests/minute)."
          : messageFromBody(body, `HTTP ${res.status} from ${safeTarget}`),
    });
  }

  /** Exponential backoff with full jitter, capped. */
  private async backoffFor(attempt: number, err: CrmApiError): Promise<number> {
    if (err.kind === "rate_limit" && err.retryAt) {
      return Math.min(this.opts.maxDelayMs, Math.max(0, err.retryAt - this.now() + 250));
    }
    const exp = this.opts.baseDelayMs * 2 ** (attempt - 1);
    const jitter = Math.random() * this.opts.baseDelayMs;
    return Math.min(this.opts.maxDelayMs, Math.round(exp + jitter));
  }
}

/** Read `X-RateLimit-Reset` (seconds or ms) into epoch ms. */
function parseRetryAt(headers: Headers): number | null {
  const raw =
    headers.get("x-ratelimit-reset") ??
    headers.get("x-ratelimit-reset-after") ??
    headers.get("retry-after");
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  // Values under ~10^12 are seconds; larger are already epoch ms.
  return n < 1e12 ? n * 1000 : n;
}
