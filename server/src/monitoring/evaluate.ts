/**
 * Three-valued condition evaluation: **matched** / **not_matched** /
 * **unavailable**.
 *
 * Why three values and not two: monitoring rules drive alerts, and an
 * opportunity whose dates were never populated must not be reported as
 * "duration under 2 days" (it isn't) nor silently dropped as "no". The third
 * outcome is surfaced in the UI as *unavailable* with a reason, which is the
 * whole point of the "never invent data" rule.
 *
 * Combination algebra (Kleene-style):
 *
 *   AND — any `not_matched` child makes the group not_matched;
 *         otherwise any `unavailable` child makes it unavailable.
 *   OR  — any `matched` child makes the group matched;
 *         otherwise any `unavailable` child makes it unavailable.
 *
 * So `unavailable` only survives when it could still change the answer.
 *
 * Text comparisons are case-insensitive and trimmed on both sides, which is
 * what people expect when they type "acme" into a filter box.
 */
import {
  calendarDay,
  meetsDurationBound,
  parseInstant,
  resolveDateScope,
} from "../domain/duration.js";
import { evaluateDuration } from "../domain/workOrder.js";
import type { CrmOpportunity } from "../crm/types.js";
import {
  SCALAR_FIELDS,
  type Condition,
  type ConditionDateScope,
  type DateCondition,
  type DurationNode,
  type FieldCondition,
  type ProductCondition,
  type ProductGroupCondition,
  type ScalarField,
  type ScalarKind,
} from "./conditions.js";

export type Outcome = "matched" | "not_matched" | "unavailable";

export interface Evaluation {
  outcome: Outcome;
  /** Present when `outcome` is `unavailable` (and sometimes when not). */
  reason?: string;
}

const matched: Evaluation = { outcome: "matched" };
const notMatched: Evaluation = { outcome: "not_matched" };

function unavailable(reason: string): Evaluation {
  return { outcome: "unavailable", reason };
}

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

/** A local `opportunities` row (snake_case columns, as written by the sync). */
export type OpportunityRow = Record<string, unknown>;

/** A local `opportunity_items` row. */
export interface ItemRow {
  id?: number;
  opportunity_id?: number;
  item_id: number | null;
  item_type: string | null;
  name: string | null;
  product_id: number | null;
  product_group_id: number | null;
  is_group?: number | null;
  is_subtotal?: number | null;
}

/** A local `products` row, projected to what group conditions need. */
export interface ProductInfo {
  name: string | null;
  product_group_id: number | null;
  product_group_name: string | null;
}

export interface EvalContext {
  row: OpportunityRow;
  /**
   * The opportunity's line items, or `null` when they were never fetched.
   * `null` is materially different from `[]`: the sync only pulls items for
   * Work Orders and recently-starting opportunities, so absence is often "we
   * have not looked yet" rather than "there are none".
   */
  items: ItemRow[] | null;
  /** All synced products, keyed by id. Built once per evaluation run. */
  products: ReadonlyMap<number, ProductInfo>;
  /** Operating timezone — every calendar comparison happens in this zone. */
  timeZone: string;
  now: Date;
}

/** Convenience: evaluate a tree against a context. */
export function evaluateCondition(c: Condition, ctx: EvalContext): Evaluation {
  switch (c.type) {
    case "group":
      return evaluateGroup(c.logic, c.children, ctx);
    case "field":
      return evaluateField(c, ctx);
    case "date":
      return evaluateDate(c, ctx);
    case "duration":
      return evaluateDurationNode(c, ctx);
    case "product":
      return evaluateProduct(c, ctx);
    case "product_group":
      return evaluateProductGroup(c, ctx);
  }
}

function evaluateGroup(
  logic: "AND" | "OR",
  children: Condition[],
  ctx: EvalContext,
): Evaluation {
  if (children.length === 0) return unavailable("Group has no conditions.");
  const results = children.map((child) => evaluateCondition(child, ctx));

  if (logic === "AND") {
    const bad = results.find((r) => r.outcome === "not_matched");
    if (bad) return notMatched;
    const pending = results.find((r) => r.outcome === "unavailable");
    if (pending) return pending;
    return matched;
  }

  const good = results.find((r) => r.outcome === "matched");
  if (good) return matched;
  const pending = results.find((r) => r.outcome === "unavailable");
  if (pending) return pending;
  return notMatched;
}

// ---------------------------------------------------------------------------
// Scalar fields
// ---------------------------------------------------------------------------

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === "" ? null : s;
}

function norm(value: unknown): string | null {
  const s = text(value);
  return s === null ? null : s.toLowerCase();
}

function asNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseTagList(raw: unknown): string[] | null {
  if (raw === null || raw === undefined || raw === "") return [];
  if (Array.isArray(raw)) return raw.map((t) => String(t));
  if (typeof raw !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.map((t) => String(t));
  } catch {
    return null;
  }
}

function evaluateField(c: FieldCondition, ctx: EvalContext): Evaluation {
  const kind: ScalarKind = SCALAR_FIELDS[c.field];
  const actual = ctx.row[c.field];

  // A column the row does not carry at all (e.g. a projection that omitted
  // it) is "we cannot decide", not "the value is absent".
  if (!(c.field in ctx.row)) {
    return unavailable(`Field "${c.field}" is not present on this record.`);
  }

  if (kind === "tags") return evaluateTags(c, actual);
  if (kind === "bool") return evaluateBool(c, actual);
  if (kind === "number") return evaluateNumeric(c, actual);
  return evaluateText(c, actual);
}

function evaluateText(c: FieldCondition, actual: unknown): Evaluation {
  const a = norm(actual);
  const wanted = c.value;

  switch (c.op) {
    case "is_empty":
      return a === null ? matched : notMatched;
    case "is_not_empty":
      return a === null ? notMatched : matched;
    case "in":
    case "not_in": {
      const list = (wanted as Array<string | number>).map((v) => String(v).toLowerCase());
      const hit = a !== null && list.includes(a);
      return c.op === "in" ? (hit ? matched : notMatched) : hit ? notMatched : matched;
    }
    default: {
      const w = norm(wanted);
      if (w === null) return unavailable("Filter value is empty.");
      // A genuinely absent value can never contain or equal a search term.
      if (a === null) return c.op === "eq" || c.op === "contains" ? notMatched : matched;
      const hit = c.op === "eq" || c.op === "neq" ? a === w : a.includes(w);
      switch (c.op) {
        case "eq":
        case "contains":
          return hit ? matched : notMatched;
        default:
          return hit ? notMatched : matched;
      }
    }
  }
}

function evaluateNumeric(c: FieldCondition, actual: unknown): Evaluation {
  const a = asNumberOrNull(actual);

  if (c.op === "is_empty") return a === null ? matched : notMatched;
  if (c.op === "is_not_empty") return a === null ? notMatched : matched;

  if (a === null) {
    // Ordering / equality against a missing number cannot be decided.
    return unavailable(`"${FIELD_NAME(c.field)}" is not populated on this record.`);
  }

  if (c.op === "in" || c.op === "not_in") {
    const list = (c.value as Array<string | number>).map(Number);
    const hit = list.includes(a);
    return c.op === "in" ? (hit ? matched : notMatched) : hit ? notMatched : matched;
  }

  const w = Number(c.value);
  if (!Number.isFinite(w)) return unavailable("Filter value is not a number.");
  switch (c.op) {
    case "eq":
      return a === w ? matched : notMatched;
    case "neq":
      return a !== w ? matched : notMatched;
    case "gt":
      return a > w ? matched : notMatched;
    case "gteq":
      return a >= w ? matched : notMatched;
    case "lt":
      return a < w ? matched : notMatched;
    case "lteq":
      return a <= w ? matched : notMatched;
    default:
      return unavailable(`Unsupported numeric operator "${String(c.op)}".`);
  }
}

function evaluateBool(c: FieldCondition, actual: unknown): Evaluation {
  if (actual === null || actual === undefined) {
    return unavailable(`"${FIELD_NAME(c.field)}" is not populated on this record.`);
  }
  const a = Boolean(actual);
  const w = Boolean(c.value);
  return a === w === (c.op === "eq") ? matched : notMatched;
}

function evaluateTags(c: FieldCondition, actual: unknown): Evaluation {
  const tags = parseTagList(actual);
  if (tags === null) return unavailable("Tag list is not a valid JSON array.");
  const wanted = norm(c.value);
  if (wanted === null) return unavailable("Filter value is empty.");
  const hit = tags.some((t) => String(t).trim().toLowerCase() === wanted);
  return c.op === "contains" ? (hit ? matched : notMatched) : hit ? notMatched : matched;
}

function FIELD_NAME(f: ScalarField): string {
  return f;
}

// ---------------------------------------------------------------------------
// Dates (calendar days in the operating timezone)
// ---------------------------------------------------------------------------

function evaluateDate(c: DateCondition, ctx: EvalContext): Evaluation {
  if (!(c.field in ctx.row)) {
    return unavailable(`Field "${c.field}" is not present on this record.`);
  }
  const instant = parseInstant(ctx.row[c.field]);
  if (!instant) {
    return unavailable(`"${c.field}" is not populated on this record.`);
  }
  const day = calendarDay(instant, ctx.timeZone);

  if (c.op === "in_scope") {
    const { from, to } = resolveDateScope(
      c.scope as ConditionDateScope,
      ctx.timeZone,
      ctx.now,
    );
    if (!from || !to) return unavailable("The selected date scope is unbounded.");
    return day >= from && day <= to ? matched : notMatched;
  }
  if (c.op === "between") {
    const to = c.valueTo as string;
    return day >= (c.value as string) && day <= to ? matched : notMatched;
  }
  const bound = c.value as string;
  switch (c.op) {
    case "before":
      return day < bound ? matched : notMatched;
    case "on_or_before":
      return day <= bound ? matched : notMatched;
    case "after":
      return day > bound ? matched : notMatched;
    case "on_or_after":
      return day >= bound ? matched : notMatched;
    default:
      return unavailable(`Unsupported date operator "${String(c.op)}".`);
  }
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

function evaluateDurationNode(c: DurationNode, ctx: EvalContext): Evaluation {
  const row = ctx.row as unknown as CrmOpportunity;
  const result = evaluateDuration(
    row,
    {
      scope: c.scope,
      quantifier: c.quantifier,
      op: c.op,
      value: c.value,
      unit: c.unit,
    },
    meetsDurationBound,
  );
  if (result.outcome === "unavailable") return unavailable(result.reason);
  return result.outcome === "matched" ? matched : notMatched;
}

// ---------------------------------------------------------------------------
// Products & product groups (always derived through line items)
// ---------------------------------------------------------------------------

/** A line item that *should* resolve to a Product but does not. */
function isUnresolvedProductLine(item: ItemRow): boolean {
  if (item.product_id != null) return false;
  if (item.item_type !== "Product") return false;
  if (item.is_group || item.is_subtotal) return false;
  return true;
}

function evaluateProduct(c: ProductCondition, ctx: EvalContext): Evaluation {
  const items = ctx.items;
  if (items === null) {
    return unavailable("Line items have not been fetched for this opportunity yet.");
  }
  if (items.length === 0) {
    return c.op === "has_not" ? matched : notMatched;
  }

  if (c.op === "name_contains") {
    const needle = String(c.value ?? "").trim().toLowerCase();
    if (!needle) return unavailable("Filter value is empty.");
    const hit = items.some((item) => {
      const names = [item.name];
      if (item.product_id != null) names.push(ctx.products.get(item.product_id)?.name ?? null);
      return names.some((n) => n != null && String(n).toLowerCase().includes(needle));
    });
    if (hit) return matched;
    if (items.some(isUnresolvedProductLine)) {
      return unavailable("Some line items have not resolved to a Product yet.");
    }
    return notMatched;
  }

  const wanted = c.productId as number;
  const hit = items.some((item) => item.product_id === wanted);
  if (c.op === "has") {
    if (hit) return matched;
    if (items.some(isUnresolvedProductLine)) {
      return unavailable("Some line items have not resolved to a Product yet.");
    }
    return notMatched;
  }
  // has_not
  if (hit) return notMatched;
  if (items.some(isUnresolvedProductLine)) {
    return unavailable("Some line items have not resolved to a Product yet.");
  }
  return matched;
}

/**
 * Resolve which product group a line item belongs to.
 *
 * Preference order: the product's own group (authoritative — Current RMS
 * attaches groups to products), then the group resolved onto the item at sync
 * time. A product line that never resolved is *unknown*, not "no group".
 */
function effectiveGroupId(
  item: ItemRow,
  products: ReadonlyMap<number, ProductInfo>,
): { id: number | null } | { unknown: true } {
  if (item.product_id != null) {
    const product = products.get(item.product_id);
    if (!product) return { unknown: true };
    return { id: product.product_group_id ?? item.product_group_id ?? null };
  }
  if (isUnresolvedProductLine(item)) return { unknown: true };
  // Non-product lines (services, group headers, subtotals) carry no group.
  return { id: item.product_group_id ?? null };
}

function evaluateProductGroup(c: ProductGroupCondition, ctx: EvalContext): Evaluation {
  const items = ctx.items;
  if (items === null) {
    return unavailable("Line items have not been fetched for this opportunity yet.");
  }
  if (items.length === 0) {
    return c.op === "has_not" ? matched : notMatched;
  }

  if (c.op === "name_contains") {
    const needle = String(c.value ?? "").trim().toLowerCase();
    if (!needle) return unavailable("Filter value is empty.");
    // Group names are short and acronym-heavy ("IT", "AV"). A plain substring
    // match makes "IT" match "Exhibitions", so compare whole words instead.
    const matches = items.some((item) => {
      if (item.product_id == null) return false;
      const info = ctx.products.get(item.product_id);
      const groupName = info?.product_group_name;
      if (!groupName) return false;
      const words = groupName.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      // Short acronyms ("IT", "AV") need whole-word matching; longer terms
      // ("light" → "Lighting") still benefit from a substring match.
      const hit = needle.length <= 3
        ? words.includes(needle)
        : groupName.toLowerCase().includes(needle);
      return hit || groupName.toLowerCase() === needle;
    });
    if (matches) return matched;
    // If nothing matched we still cannot say "no" while products are missing.
    const missingProduct = items.some(
      (item) => item.item_type === "Product" && item.product_id != null && !ctx.products.has(item.product_id),
    );
    if (missingProduct) return unavailable("Some line items' products are not synced yet.");
    return notMatched;
  }

  const wanted = c.productGroupId as number;
  let sawUnknown = false;
  let hit = false;
  for (const item of items) {
    const resolved = effectiveGroupId(item, ctx.products);
    if ("unknown" in resolved) {
      sawUnknown = true;
      continue;
    }
    if (resolved.id === wanted) hit = true;
  }

  if (c.op === "has") {
    if (hit) return matched;
    return sawUnknown
      ? unavailable("Some line items have not resolved to a product group yet.")
      : notMatched;
  }
  if (hit) return notMatched;
  return sawUnknown
    ? unavailable("Some line items have not resolved to a product group yet.")
    : matched;
}

// ---------------------------------------------------------------------------
// Batch helpers
// ---------------------------------------------------------------------------

export interface EvaluationSummary {
  matched: number;
  notMatched: number;
  unavailable: number;
}

/**
 * The parts of a loaded dataset a single evaluation needs.
 *
 * Declared here (rather than in `rules.ts`) so `contextFor` can live beside
 * `EvalContext` without dragging the database layer into this module.
 */
export interface DatasetLike {
  itemsById: ReadonlyMap<number, ItemRow[]>;
  products: ReadonlyMap<number, ProductInfo>;
  timeZone: string;
  now: Date;
}

/**
 * Build the evaluation context for one opportunity row.
 *
 * `items_fetched` is the hinge: it distinguishes "the sync asked and there
 * were no line items" (`[]`) from "the sync never asked" (`null`). Only the
 * latter makes a product condition unavailable.
 */
export function contextFor(dataset: DatasetLike, row: OpportunityRow): EvalContext {
  const id = Number(row.id);
  const fetched = row.items_fetched === 1 || row.items_fetched === true;
  return {
    row,
    items: fetched ? (dataset.itemsById.get(id) ?? []) : null,
    products: dataset.products,
    timeZone: dataset.timeZone,
    now: dataset.now,
  };
}

/** Tally a list of evaluations (used by the rules engine and the UI). */
export function summarise(results: readonly Evaluation[]): EvaluationSummary {
  const out: EvaluationSummary = { matched: 0, notMatched: 0, unavailable: 0 };
  for (const r of results) {
    if (r.outcome === "matched") out.matched++;
    else if (r.outcome === "not_matched") out.notMatched++;
    else out.unavailable++;
  }
  return out;
}
