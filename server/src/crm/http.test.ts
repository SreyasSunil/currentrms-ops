import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { CrmHttpClient, buildQueryString } from "./http.js";
import { CrmApiError } from "./errors.js";

/** Build a client whose fetch is fully controlled by the test. */
function makeClient(
  impl: (url: string, init: RequestInit) => Promise<Response>,
  overrides: Partial<ConstructorParameters<typeof CrmHttpClient>[0]> = {},
) {
  const sleepCalls: number[] = [];
  const client = new CrmHttpClient({
    baseUrl: "https://api.current-rms.com/api/v1",
    subdomain: "acme",
    apiKey: "secret-key-123",
    fetchImpl: impl as unknown as typeof fetch,
    sleepImpl: async (ms) => {
      sleepCalls.push(ms);
    },
    ...overrides,
  });
  return { client, sleepCalls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

describe("buildQueryString", () => {
  it("serialises scalars", () => {
    assert.equal(buildQueryString({ page: 2, per_page: 100 }), "?page=2&per_page=100");
  });

  it("serialises nested filter objects into Ransack brackets", () => {
    const qs = buildQueryString({ q: { name_cont: "Acme" } });
    assert.ok(qs.includes("q%5Bname_cont%5D=Acme"), qs);
  });

  it("serialises arrays as repeated key[]= params", () => {
    const qs = buildQueryString({ q: { id_in: [1, 2] } });
    assert.ok(qs.includes("q%5Bid_in%5D%5B%5D=1"), qs);
    assert.ok(qs.includes("q%5Bid_in%5D%5B%5D=2"), qs);
  });

  it("serialises sort arrays", () => {
    const qs = buildQueryString({ q: { s: ["created_at desc"] } });
    assert.ok(qs.includes("q%5Bs%5D%5B%5D=created_at+desc"), qs);
  });

  it("encodes booleans as true/false", () => {
    assert.equal(buildQueryString({ q: { active_true: true } }), "?q%5Bactive_true%5D=true");
  });

  it("skips null, undefined and empty values", () => {
    assert.equal(buildQueryString({ a: null, b: undefined, c: "" }), "");
    assert.equal(buildQueryString(undefined), "");
  });
});

describe("authentication", () => {
  it("sends the two documented headers on every request", async () => {
    let seen: Headers | undefined;
    const { client } = makeClient(async (_url, init) => {
      seen = new Headers(init.headers);
      return json({ products: [], meta: { total_row_count: 0 } });
    });

    await client.get("/products");
    assert.ok(seen);
    assert.equal(seen.get("X-SUBDOMAIN"), "acme");
    assert.equal(seen.get("X-AUTH-TOKEN"), "secret-key-123");
    assert.equal(seen.get("Accept"), "application/json");
  });

  it("includes X-TIME-ZONE only when configured", async () => {
    let seen: Headers | undefined;
    const { client } = makeClient(
      async (_url, init) => {
        seen = new Headers(init.headers);
        return json({});
      },
      { timeZone: "Europe/London" },
    );
    await client.get("/products");
    assert.equal(seen?.get("X-TIME-ZONE"), "Europe/London");
  });

  it("refuses to construct without credentials", () => {
    assert.throws(
      () =>
        new CrmHttpClient({
          baseUrl: "https://api.current-rms.com/api/v1",
          subdomain: "",
          apiKey: "",
        }),
      /credentials are missing/i,
    );
  });

  it("never puts the API key in the request URL", async () => {
    let url = "";
    const { client } = makeClient(async (u) => {
      url = u;
      return json({});
    });
    await client.get("/products", { query: { page: 1 } });
    assert.ok(!url.includes("secret-key-123"), `key leaked into URL: ${url}`);
    assert.ok(!url.includes("apikey"), `apikey param leaked into URL: ${url}`);
  });
});

describe("error classification", () => {
  const cases: Array<[number, string]> = [
    [401, "auth"],
    [403, "forbidden"],
    [404, "not_found"],
    [422, "validation"],
    [429, "rate_limit"],
    [500, "server"],
    [503, "server"],
  ];

  for (const [status, kind] of cases) {
    it(`maps HTTP ${status} to "${kind}"`, async () => {
      const { client } = makeClient(async () => json({ error: "x" }, status));
      await assert.rejects(
        () => client.get("/products"),
        (err: unknown) => {
          assert.ok(err instanceof CrmApiError);
          assert.equal(err.kind, kind);
          assert.equal(err.status, status);
          return true;
        },
      );
    });
  }

  it("extracts a readable message from a Rails-style errors body", async () => {
    const { client } = makeClient(async () =>
      json({ errors: { starts_at: ["can't be blank"] } }, 422),
    );
    await assert.rejects(
      () => client.get("/opportunities"),
      (err: unknown) => {
        assert.ok(err instanceof CrmApiError);
        assert.match(err.message, /starts_at/);
        assert.match(err.message, /can't be blank/);
        return true;
      },
    );
  });

  it("treats a non-JSON success body as malformed", async () => {
    const { client } = makeClient(
      async () => new Response("<html>oops</html>", { status: 200 }),
    );
    await assert.rejects(
      () => client.get("/products"),
      (err: unknown) => err instanceof CrmApiError && err.kind === "malformed",
    );
  });

  it("maps a network failure to kind 'network'", async () => {
    const { client } = makeClient(async () => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(
      () => client.get("/products"),
      (err: unknown) => err instanceof CrmApiError && err.kind === "network",
    );
  });
});

describe("retry behaviour", () => {
  it("retries a 500 and succeeds on the second attempt", async () => {
    let calls = 0;
    const { client, sleepCalls } = makeClient(async () => {
      calls++;
      return calls === 1 ? json({ error: "boom" }, 500) : json({ ok: true });
    });

    const res = (await client.get<{ ok: boolean }>("/products")) as { ok: boolean };
    assert.equal(res.ok, true);
    assert.equal(calls, 2);
    assert.equal(sleepCalls.length, 1);
    assert.ok(sleepCalls[0] > 0, "backoff should delay before retrying");
  });

  it("gives up after maxAttempts", async () => {
    let calls = 0;
    const { client } = makeClient(
      async () => {
        calls++;
        return json({ error: "boom" }, 500);
      },
      { maxAttempts: 3 },
    );

    await assert.rejects(() => client.get("/products"));
    assert.equal(calls, 3);
  });

  it("does NOT retry a 401 (credentials will not fix themselves)", async () => {
    let calls = 0;
    const { client } = makeClient(async () => {
      calls++;
      return json({ error: "bad key" }, 401);
    });

    await assert.rejects(() => client.get("/products"));
    assert.equal(calls, 1);
  });

  it("does NOT retry a 404", async () => {
    let calls = 0;
    const { client } = makeClient(async () => {
      calls++;
      return json({ error: "nope" }, 404);
    });
    await assert.rejects(() => client.get("/opportunities/999"));
    assert.equal(calls, 1);
  });

  it("honours X-RateLimit-Reset on 429 before retrying", async () => {
    let calls = 0;
    const resetAt = Math.floor(Date.now() / 1000) + 2; // 2 seconds from now
    const { client, sleepCalls } = makeClient(async () => {
      calls++;
      return calls === 1
        ? json({ error: "rate limited" }, 429, { "X-RateLimit-Reset": String(resetAt) })
        : json({ ok: true });
    });

    const res = (await client.get<{ ok: boolean }>("/products")) as { ok: boolean };
    assert.equal(res.ok, true);
    assert.equal(calls, 2);
    // The retry delay must reflect the server-provided reset time (~2s),
    // not just the base backoff.
    assert.ok(sleepCalls[0] >= 1000, `expected >=1000ms, got ${sleepCalls[0]}`);
  });
});

describe("rate limiting", () => {
  it("blocks once maxPerMinute is exhausted within a rolling window", async () => {
    let calls = 0;
    // Fake clock: `sleep` advances it, so the rolling window rolls without
    // the test waiting real seconds.
    let clock = 1_000_000;
    const { client, sleepCalls } = makeClient(
      async () => {
        calls++;
        return json({ n: calls });
      },
      {
        maxPerMinute: 3,
        maxAttempts: 1,
        nowImpl: () => clock,
        sleepImpl: async (ms) => {
          sleepCalls.push(ms);
          clock += ms;
        },
      },
    );

    // First 3 pass immediately.
    await client.get("/a");
    await client.get("/b");
    await client.get("/c");
    assert.equal(sleepCalls.length, 0, "no throttling while under the limit");

    // The 4th must wait for the oldest stamp to age out.
    await client.get("/d");
    assert.equal(calls, 4);
    assert.ok(sleepCalls.length >= 1, "expected the 4th request to be delayed");
    assert.ok(sleepCalls[0] > 0, "expected a positive delay");
    // The wait should be roughly the remainder of the 60s window (plus the
    // limiter's 5ms safety margin), not a full extra minute.
    assert.ok(sleepCalls[0] <= 60_010, `expected <=60010ms, got ${sleepCalls[0]}`);
  });

  it("caps concurrent requests at maxConcurrent", async () => {
    let inFlight = 0;
    let peak = 0;
    const { client } = makeClient(
      async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        inFlight--;
        return json({});
      },
      { maxConcurrent: 2, maxPerMinute: 100, maxAttempts: 1 },
    );

    await Promise.all([client.get("/1"), client.get("/2"), client.get("/3"), client.get("/4")]);
    assert.ok(peak <= 2, `expected <=2 concurrent, saw ${peak}`);
    assert.ok(peak >= 1);
  });
});

describe("response handling", () => {
  it("returns parsed JSON on 200", async () => {
    const { client } = makeClient(async () => json({ products: [{ id: 1 }] }));
    const res = (await client.get<{ products: unknown[] }>("/products")) as {
      products: unknown[];
    };
    assert.equal(res.products.length, 1);
  });

  it("returns undefined for 204 No Content", async () => {
    const { client } = makeClient(async () => new Response(null, { status: 204 }));
    const res = await client.get("/x");
    assert.equal(res, undefined);
  });

  it("propagates an AbortSignal cancellation as a timeout-kind error", async () => {
    const controller = new AbortController();
    const { client } = makeClient(async (_url, init) => {
      // Simulate the caller aborting mid-flight.
      if ((init.signal as AbortSignal)?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    });

    await assert.rejects(
      () => client.get("/slow", { signal: controller.signal }),
      (err: unknown) => err instanceof CrmApiError && err.kind === "timeout",
    );
  });
});

// `mock` is imported so node:test reports the file as a mock-using suite.
void mock;
