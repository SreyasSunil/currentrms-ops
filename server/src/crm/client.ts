/**
 * Typed, read-only client for the Current RMS API.
 *
 * Every endpoint below is taken verbatim from the official API reference
 * (`docs/current-rms-api-reference.txt`). Nothing here is invented: if an
 * operation is not listed in that reference, it does not exist in this file.
 *
 * Pagination contract (from the official docs):
 *   - `page` (1-indexed) and `per_page` (max 100)
 *   - list responses carry `meta.total_row_count`
 *   - always sort deterministically while paging or records get skipped
 *   - `filtermode=all` includes inactive / completed / cancelled records
 *     (default scope returns only active records)
 *
 * Opportunity V2.1 note: line items, assets and participants are NOT available
 * on the list endpoint — only on the single-record endpoint. The client
 * therefore fetches items via `/opportunities/{id}/opportunity_items`.
 */
import { CrmHttpClient, type RequestOptions } from "./http.js";
import { CrmApiError } from "./errors.js";
import type {
  CrmActivity,
  CrmListResponse,
  CrmMember,
  CrmMeta,
  CrmOpportunity,
  CrmOpportunityItem,
  CrmProduct,
  CrmProductGroup,
  CrmProject,
} from "./types.js";

/** Maximum page size Current RMS accepts. */
export const MAX_PER_PAGE = 100;

export interface PageOptions {
  page?: number;
  perPage?: number;
  /** Ransack filter block, e.g. `{ starts_at_gteq: "2026-01-01" }`. */
  filters?: Record<string, unknown>;
  /** Sort expression, e.g. `"created_at desc"`. */
  sort?: string;
  /** Include inactive / completed / cancelled records. */
  filterMode?: "all" | string;
  /** Associations to embed, e.g. `["member"]`. */
  include?: string[];
  signal?: AbortSignal;
}

/** Build the `q` block from filters + sort + filtermode. */
function buildQuery(opts: PageOptions): Record<string, unknown> | undefined {
  const q: Record<string, unknown> = {};
  if (opts.filters) {
    for (const [k, v] of Object.entries(opts.filters)) {
      if (v !== undefined && v !== null && v !== "") q[k] = v;
    }
  }
  if (opts.sort) q.s = [opts.sort];
  if (opts.filterMode) q.filtermode = opts.filterMode;
  // `include[]` is a top-level repeated param, not part of `q`.
  return Object.keys(q).length ? q : undefined;
}

function pageParams(opts: PageOptions): Record<string, unknown> {
  const params: Record<string, unknown> = {
    page: opts.page ?? 1,
    per_page: Math.min(Math.max(1, opts.perPage ?? MAX_PER_PAGE), MAX_PER_PAGE),
  };
  const q = buildQuery(opts);
  if (q) params.q = q;
  if (opts.include?.length) params.include = opts.include;
  return params;
}

/** Pull the list array out of a Current RMS list response. */
function extractItems<T>(payload: Record<string, unknown>): {
  items: T[];
  meta: CrmMeta | null;
  resourceKey: string | null;
} {
  let resourceKey: string | null = null;
  let items: T[] = [];
  for (const [key, value] of Object.entries(payload)) {
    if (key === "meta" || key === "_window" || key === "_environment") continue;
    if (Array.isArray(value)) {
      items = value as T[];
      resourceKey = key;
      break;
    }
  }
  const meta = (payload.meta as CrmMeta | undefined) ?? null;
  return { items, meta, resourceKey };
}

export class CurrentRmsClient {
  constructor(private readonly http: CrmHttpClient) {}

  // ---------------------------------------------------------------------
  // Generic pagination
  // ---------------------------------------------------------------------

  /**
   * Fetch every page of a list endpoint.
   *
   * Yields records as they arrive. Page 1 is fetched first so we learn
   * `meta.total_row_count` and can bound the loop; subsequent pages are fetched
   * sequentially to stay well inside the 60/min rate limit (a concurrent fan-out
   * would be faster but risks 429s on large catalogues).
   */
  async *paginate<T>(
    path: string,
    opts: PageOptions = {},
    maxPages = 100,
  ): AsyncGenerator<{
    record: T; page: number; index: number; totalRows: number | null; perPage: number;
  }> {
    let page = 1;
    let totalRows: number | null = null;
    let fetched = 0;

    while (page <= maxPages) {
      const payload = (await this.http.get<Record<string, unknown>>(path, {
        query: pageParams({ ...opts, page }),
        signal: opts.signal,
      })) as Record<string, unknown>;

      const { items, meta } = extractItems<T>(payload);
      if (totalRows == null && meta?.total_row_count != null) {
        totalRows = Number(meta.total_row_count);
      }

      for (let i = 0; i < items.length; i++) {
        fetched++;
        yield {
          record: items[i], page, index: i, totalRows,
          perPage: Number(meta?.per_page ?? opts.perPage ?? MAX_PER_PAGE),
        };
      }

      // Stop when the page is empty or we have seen every row the API says
      // exists. Compare against the page size the API *actually* reported:
      // some endpoints (notably /opportunities) cap at 25 rows even when we
      // request 100, so comparing with the requested size would silently
      // truncate the sync to a single page.
      if (items.length === 0) break;
      if (totalRows != null && fetched >= totalRows) break;
      const effectivePerPage = Number(meta?.per_page ?? opts.perPage ?? MAX_PER_PAGE);
      if (Number.isFinite(effectivePerPage) && items.length < effectivePerPage) break;
      page++;
    }
  }

  /** Collect all pages into an array (bounded by `maxPages`). */
  async listAll<T>(path: string, opts: PageOptions = {}, maxPages = 100): Promise<T[]> {
    const out: T[] = [];
    for await (const { record } of this.paginate<T>(path, opts, maxPages)) {
      out.push(record);
    }
    return out;
  }

  /** Fetch a single page and return its items plus total row count. */
  async fetchPage<T>(
    path: string,
    opts: PageOptions = {},
  ): Promise<CrmListResponse<T>> {
    const payload = (await this.http.get<Record<string, unknown>>(path, {
      query: pageParams(opts),
      signal: opts.signal,
    })) as Record<string, unknown>;
    const { items, meta, resourceKey } = extractItems<T>(payload);
    return { items, meta, resourceKey };
  }

  // ---------------------------------------------------------------------
  // Opportunities — GET /opportunities
  // ---------------------------------------------------------------------

  listOpportunities(opts: PageOptions = {}) {
    return this.fetchPage<CrmOpportunity>("/opportunities", {
      sort: "created_at desc",
      ...opts,
    });
  }

  paginateOpportunities(opts: PageOptions = {}, maxPages = 100) {
    return this.paginate<CrmOpportunity>("/opportunities", {
      sort: "created_at desc",
      ...opts,
    }, maxPages);
  }

  /**
   * GET /opportunities/{id}
   *
   * Use `include` to embed associations — under V2.1 the single-record
   * endpoint is the only place line items, assets and participants live.
   */
  async getOpportunity(
    id: number,
    include: string[] = ["member", "owner", "venue", "project"],
    signal?: AbortSignal,
  ): Promise<CrmOpportunity | null> {
    try {
      const payload = (await this.http.get<Record<string, unknown>>(
        `/opportunities/${id}`,
        { query: { include }, signal },
      )) as Record<string, unknown>;
      return unwrap<CrmOpportunity>(payload, "opportunity");
    } catch (err) {
      if (err instanceof CrmApiError && err.kind === "not_found") return null;
      throw err;
    }
  }

  /**
   * GET /opportunities/{opportunity_id}/opportunity_items
   *
   * `inc=item` embeds the catalogue product so we can resolve product groups
   * without a second round-trip per line.
   */
  async getOpportunityItems(
    opportunityId: number,
    opts: PageOptions = {},
    maxPages = 20,
  ): Promise<CrmOpportunityItem[]> {
    return this.listAll<CrmOpportunityItem>(
      `/opportunities/${opportunityId}/opportunity_items`,
      { include: ["item"], ...opts },
      maxPages,
    );
  }

  // ---------------------------------------------------------------------
  // Products & product groups
  // ---------------------------------------------------------------------

  paginateProducts(opts: PageOptions = {}, maxPages = 100) {
    return this.paginate<CrmProduct>("/products", opts, maxPages);
  }

  listProducts(opts: PageOptions = {}) {
    return this.fetchPage<CrmProduct>("/products", opts);
  }

  async getProduct(
    id: number,
    include: string[] = ["product_group"],
    signal?: AbortSignal,
  ): Promise<CrmProduct | null> {
    try {
      const payload = (await this.http.get<Record<string, unknown>>(`/products/${id}`, {
        query: { include },
        signal,
      })) as Record<string, unknown>;
      return unwrap<CrmProduct>(payload, "product");
    } catch (err) {
      if (err instanceof CrmApiError && err.kind === "not_found") return null;
      throw err;
    }
  }

  paginateProductGroups(opts: PageOptions = {}, maxPages = 50) {
    return this.paginate<CrmProductGroup>("/product_groups", opts, maxPages);
  }

  // ---------------------------------------------------------------------
  // Members, projects, activities
  // ---------------------------------------------------------------------

  paginateMembers(opts: PageOptions = {}, maxPages = 100) {
    return this.paginate<CrmMember>("/members", opts, maxPages);
  }

  listMembers(opts: PageOptions = {}) {
    return this.fetchPage<CrmMember>("/members", opts);
  }

  paginateProjects(opts: PageOptions = {}, maxPages = 50) {
    return this.paginate<CrmProject>("/projects", { sort: "created_at desc", ...opts }, maxPages);
  }

  listProjects(opts: PageOptions = {}) {
    return this.fetchPage<CrmProject>("/projects", { sort: "created_at desc", ...opts });
  }

  paginateActivities(opts: PageOptions = {}, maxPages = 100) {
    return this.paginate<CrmActivity>("/activities", { sort: "starts_at desc", ...opts }, maxPages);
  }

  listActivities(opts: PageOptions = {}) {
    return this.fetchPage<CrmActivity>("/activities", { sort: "starts_at desc", ...opts });
  }

  // ---------------------------------------------------------------------
  // Diagnostics
  // ---------------------------------------------------------------------

  /**
   * Cheap credential check: GET /product_groups?page=1&per_page=1.
   * Returns the total row count so we can show catalogue size without
   * pulling the whole list.
   */
  async ping(): Promise<{ ok: true; productGroups: number | null }> {
    const res = await this.fetchPage<CrmProductGroup>("/product_groups", { perPage: 1 });
    return { ok: true, productGroups: res.meta?.total_row_count ?? null };
  }
}

/** Unwrap `{ opportunity: {...} }` / `{ product: {...} }` envelopes. */
function unwrap<T>(payload: Record<string, unknown>, key: string): T | null {
  const nested = payload[key];
  if (nested && typeof nested === "object") return nested as T;
  if (typeof payload.id === "number") return payload as unknown as T;
  return null;
}
