/**
 * Condition trees for monitoring rules and saved list filters.
 *
 * One model powers both: a saved filter on the Opportunities page and a
 * Monitoring Rule are the same JSON shape, so the UI only needs one builder.
 *
 * Design rules (deliberate, so nothing is silently invented):
 *
 *   - **Allow-listed fields only.** A condition may reference a field that
 *     actually exists on the local `opportunities` row. Unknown fields are a
 *     hard error at validation time rather than a column that quietly matches
 *     nothing.
 *   - **Validation is total.** `normaliseConditions()` either returns a
 *     well-formed tree or throws `ConditionError` carrying the JSON path of
 *     the offending node, which the API turns into a 400 with a useful
 *     message.
 *   - **Three-valued evaluation.** The tree is evaluated by
 *     `monitoring/evaluate.ts` as matched / not_matched / *unavailable*.
 *     "Unavailable" means the data needed to decide is missing (no dates,
 *     line items never fetched). It is never collapsed into a match or a
 *     non-match.
 *
 * Node types:
 *
 *   group       nested AND / OR of other nodes
 *   field       a scalar comparison against an opportunity column
 *   date        a calendar-day comparison (timezone aware)
 *   duration    the `starts_at → ends_at` span, or the nine scheduler stages
 *   product         line-item → Product checks
 *   product_group   line-item → Product Group checks (always derived from
 *                   `opportunity_items.product_id → products.product_group_id`)
 */
import type { DurationUnit } from "../domain/duration.js";
import type {
  DurationQuantifier,
  DurationScope,
} from "../domain/workOrder.js";

// ---------------------------------------------------------------------------
// Field catalogue
// ---------------------------------------------------------------------------

export type ScalarKind = "text" | "number" | "bool" | "tags";

/**
 * Scalar columns a condition may read, with their comparison semantics.
 * `tags` is the JSON array stored in `opportunities.tag_list`.
 */
export const SCALAR_FIELDS = {
  number: "text",
  subject: "text",
  description: "text",
  reference: "text",
  state: "number",
  state_name: "text",
  status: "number",
  status_name: "text",
  member_id: "number",
  member_name: "text",
  project_id: "number",
  project_name: "text",
  venue_id: "number",
  venue_name: "text",
  owned_by: "number",
  owner_name: "text",
  store_id: "number",
  is_work_order: "bool",
  charge_total: "number",
  chargeable_days: "number",
  duration_minutes: "number",
  tag_list: "tags",
} as const satisfies Record<string, ScalarKind>;

export type ScalarField = keyof typeof SCALAR_FIELDS;

export type ScalarOp =
  | "eq"
  | "neq"
  | "contains"
  | "not_contains"
  | "in"
  | "not_in"
  | "gt"
  | "gteq"
  | "lt"
  | "lteq"
  | "is_empty"
  | "is_not_empty";

/** Which operators each field kind accepts. */
export const SCALAR_OPS = {
  text: ["eq", "neq", "contains", "not_contains", "in", "not_in", "is_empty", "is_not_empty"],
  number: ["eq", "neq", "gt", "gteq", "lt", "lteq", "in", "not_in", "is_empty", "is_not_empty"],
  bool: ["eq", "neq"],
  tags: ["contains", "not_contains"],
} as const satisfies Record<ScalarKind, readonly ScalarOp[]>;

/** Every date-bearing column on the opportunity row (core + 9 stages × 2). */
export const DATE_FIELDS = [
  "starts_at",
  "ends_at",
  "charge_starts_at",
  "charge_ends_at",
  "ordered_at",
  "quote_invalid_at",
  "crm_created_at",
  "crm_updated_at",
  "prep_starts_at",
  "prep_ends_at",
  "load_starts_at",
  "load_ends_at",
  "deliver_starts_at",
  "deliver_ends_at",
  "setup_starts_at",
  "setup_ends_at",
  "show_starts_at",
  "show_ends_at",
  "takedown_starts_at",
  "takedown_ends_at",
  "collect_starts_at",
  "collect_ends_at",
  "unload_starts_at",
  "unload_ends_at",
  "deprep_starts_at",
  "deprep_ends_at",
] as const;

export type DateField = (typeof DATE_FIELDS)[number];

export type DateOp =
  | "before"
  | "after"
  | "on_or_before"
  | "on_or_after"
  | "between"
  | "in_scope";

/** Relative scopes shared with the Upcoming Jobs page. */
export const DATE_SCOPES = [
  "all",
  "today",
  "tomorrow",
  "next_7_days",
  "next_30_days",
  "this_week",
  "next_week",
] as const;

export type ConditionDateScope = (typeof DATE_SCOPES)[number];

export type DurationOp = "lt" | "lteq" | "gt" | "gteq" | "eq";

// ---------------------------------------------------------------------------
// Node shapes
// ---------------------------------------------------------------------------

export type ConditionLogic = "AND" | "OR";

export interface GroupCondition {
  type: "group";
  logic: ConditionLogic;
  children: Condition[];
}

export interface FieldCondition {
  type: "field";
  field: ScalarField;
  op: ScalarOp;
  value?: string | number | boolean | Array<string | number>;
}

export interface DateCondition {
  type: "date";
  field: DateField;
  op: DateOp;
  /** `YYYY-MM-DD`, inclusive, in the operating timezone. */
  value?: string;
  /** Upper bound for `between` (`YYYY-MM-DD`, inclusive). */
  valueTo?: string;
  /** Required by `in_scope`. */
  scope?: ConditionDateScope;
}

export interface DurationNode {
  type: "duration";
  scope: DurationScope;
  quantifier: DurationQuantifier;
  op: DurationOp;
  value: number;
  unit: DurationUnit;
}

export interface ProductCondition {
  type: "product";
  op: "has" | "has_not" | "name_contains";
  productId?: number;
  value?: string;
}

export interface ProductGroupCondition {
  type: "product_group";
  op: "has" | "has_not" | "name_contains";
  productGroupId?: number;
  value?: string;
}

export type Condition =
  | GroupCondition
  | FieldCondition
  | DateCondition
  | DurationNode
  | ProductCondition
  | ProductGroupCondition;

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** Thrown for any malformed condition tree; `path` locates the bad node. */
export class ConditionError extends Error {
  readonly path: string;
  constructor(message: string, path: string) {
    super(message);
    this.name = "ConditionError";
    this.path = path;
  }
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Guards against pathological nesting from untrusted JSON. */
const MAX_DEPTH = 8;

function fail(message: string, path: string): never {
  throw new ConditionError(message, path);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function requireDay(value: unknown, path: string): string {
  if (typeof value !== "string" || !DAY_RE.test(value)) {
    fail(`Expected a calendar day as YYYY-MM-DD, got ${JSON.stringify(value)}.`, path);
  }
  // Reject impossible dates such as 2026-02-31.
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    fail(`Not a real calendar day: ${value}.`, path);
  }
  return value;
}

function normaliseField(node: Record<string, unknown>, path: string): FieldCondition {
  const field = node.field;
  if (typeof field !== "string" || !(field in SCALAR_FIELDS)) {
    fail(
      `Unknown field ${JSON.stringify(field)}. Allowed: ${Object.keys(SCALAR_FIELDS).join(", ")}.`,
      `${path}.field`,
    );
  }
  const kind = SCALAR_FIELDS[field as ScalarField];
  const op = node.op;
  if (typeof op !== "string" || !(SCALAR_OPS[kind] as readonly string[]).includes(op)) {
    fail(
      `Operator ${JSON.stringify(op)} is not valid for a ${kind} field. Allowed: ${SCALAR_OPS[kind].join(", ")}.`,
      `${path}.op`,
    );
  }
  const scalarOp = op as ScalarOp;
  const out: FieldCondition = { type: "field", field: field as ScalarField, op: scalarOp };

  if (scalarOp === "is_empty" || scalarOp === "is_not_empty") {
    if (node.value !== undefined && node.value !== null) {
      fail(`Operator ${scalarOp} takes no value.`, `${path}.value`);
    }
    return out;
  }

  if (scalarOp === "in" || scalarOp === "not_in") {
    const list = node.value;
    if (!Array.isArray(list) || list.length === 0) {
      fail(`Operator ${scalarOp} requires a non-empty array value.`, `${path}.value`);
    }
    const coerced = list.map((v, i) =>
      kind === "number"
        ? asNumber(v, `${path}.value[${i}]`)
        : kind === "bool"
          ? asBoolean(v, `${path}.value[${i}]`)
          : asString(v, `${path}.value[${i}]`),
    );
    out.value = coerced as Array<string | number>;
    return out;
  }

  if (kind === "number") {
    out.value = asNumber(node.value, `${path}.value`);
    return out;
  }
  if (kind === "bool") {
    out.value = asBoolean(node.value, `${path}.value`);
    return out;
  }
  out.value = asString(node.value, `${path}.value`);
  return out;
}

function asNumber(v: unknown, path: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    fail(`Expected a finite number, got ${JSON.stringify(v)}.`, path);
  }
  return v;
}

function asString(v: unknown, path: string): string {
  if (typeof v !== "string" || v.trim() === "") {
    fail(`Expected a non-empty string, got ${JSON.stringify(v)}.`, path);
  }
  return v;
}

function asBoolean(v: unknown, path: string): boolean {
  if (typeof v === "boolean") return v;
  if (v === 0 || v === 1) return v === 1;
  fail(`Expected a boolean, got ${JSON.stringify(v)}.`, path);
}

function normaliseDate(node: Record<string, unknown>, path: string): DateCondition {
  const field = node.field;
  if (typeof field !== "string" || !(DATE_FIELDS as readonly string[]).includes(field)) {
    fail(
      `Unknown date field ${JSON.stringify(field)}. Allowed: ${DATE_FIELDS.join(", ")}.`,
      `${path}.field`,
    );
  }
  const op = node.op;
  if (typeof op !== "string" || !(["before", "after", "on_or_before", "on_or_after", "between", "in_scope"] as string[]).includes(op)) {
    fail(`Unknown date operator ${JSON.stringify(op)}.`, `${path}.op`);
  }
  const dateOp = op as DateOp;
  const out: DateCondition = { type: "date", field: field as DateField, op: dateOp };

  if (dateOp === "in_scope") {
    const scope = node.scope;
    if (typeof scope !== "string" || !(DATE_SCOPES as readonly string[]).includes(scope)) {
      fail(
        `Unknown date scope ${JSON.stringify(scope)}. Allowed: ${DATE_SCOPES.join(", ")}.`,
        `${path}.scope`,
      );
    }
    if (scope === "all") {
      fail(`Scope "all" is not a filter — omit the condition instead.`, `${path}.scope`);
    }
    out.scope = scope as ConditionDateScope;
    return out;
  }

  out.value = requireDay(node.value, `${path}.value`);
  if (dateOp === "between") {
    out.valueTo = requireDay(node.valueTo, `${path}.valueTo`);
    if (out.valueTo < out.value) {
      fail(`"between" upper bound (${out.valueTo}) is before its lower bound (${out.value}).`, `${path}.valueTo`);
    }
  } else if (node.valueTo !== undefined && node.valueTo !== null) {
    fail(`Operator ${dateOp} takes a single value; only "between" takes valueTo.`, `${path}.valueTo`);
  }
  return out;
}

function normaliseDuration(node: Record<string, unknown>, path: string): DurationNode {
  const scope = node.scope;
  if (scope !== "total" && scope !== "stages") {
    fail(`Duration scope must be "total" or "stages".`, `${path}.scope`);
  }
  const quantifier = node.quantifier;
  if (quantifier !== "any" && quantifier !== "all") {
    fail(`Duration quantifier must be "any" or "all".`, `${path}.quantifier`);
  }
  const op = node.op;
  if (typeof op !== "string" || !(["lt", "lteq", "gt", "gteq", "eq"] as string[]).includes(op)) {
    fail(`Unknown duration operator ${JSON.stringify(op)}.`, `${path}.op`);
  }
  const unit = node.unit;
  if (unit !== "minutes" && unit !== "hours" && unit !== "days") {
    fail(`Duration unit must be "minutes", "hours" or "days".`, `${path}.unit`);
  }
  return {
    type: "duration",
    scope,
    // The quantifier only means anything when measuring the stage set; the
    // `total` scope has exactly one span. Normalise so the UI never shows a
    // dead control as if it mattered.
    quantifier: scope === "stages" ? quantifier : "any",
    op: op as DurationOp,
    value: asNumber(node.value, `${path}.value`),
    unit,
  };
}

function normaliseProduct(
  node: Record<string, unknown>,
  path: string,
): ProductCondition | ProductGroupCondition {
  const isGroup = node.type === "product_group";
  const idKey = isGroup ? "productGroupId" : "productId";
  const op = node.op;
  if (typeof op !== "string" || !["has", "has_not", "name_contains"].includes(op)) {
    fail(`Unknown ${isGroup ? "product group" : "product"} operator ${JSON.stringify(op)}.`, `${path}.op`);
  }
  if (op === "name_contains") {
    const value = asString(node.value, `${path}.value`);
    if (node[idKey] !== undefined && node[idKey] !== null) {
      fail(`Operator name_contains takes a name, not an id.`, `${path}.${idKey}`);
    }
    return isGroup
      ? { type: "product_group", op: "name_contains", value }
      : { type: "product", op: "name_contains", value };
  }
  const raw = node[idKey];
  const id = typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : null;
  if (id == null) {
    fail(
      `Operator ${op} requires a positive ${isGroup ? "productGroupId" : "productId"}.`,
      `${path}.${idKey}`,
    );
  }
  return isGroup
    ? { type: "product_group", op: op as "has" | "has_not", productGroupId: id }
    : { type: "product", op: op as "has" | "has_not", productId: id };
}

/**
 * Validate and normalise an untrusted condition tree (JSON from the API).
 *
 * @throws {ConditionError} with the JSON path of the first invalid node.
 */
export function normaliseConditions(input: unknown, path = "conditions", depth = 0): Condition {
  if (depth > MAX_DEPTH) {
    fail(`Condition tree is nested more than ${MAX_DEPTH} levels deep.`, path);
  }
  if (!isPlainObject(input)) {
    fail(`Expected a condition object, got ${JSON.stringify(input)}.`, path);
  }
  const type = input.type;
  switch (type) {
    case "group": {
      const logic = input.logic;
      if (logic !== "AND" && logic !== "OR") {
        fail(`Group logic must be "AND" or "OR".`, `${path}.logic`);
      }
      const children = input.children;
      if (!Array.isArray(children)) {
        fail(`Group "children" must be an array.`, `${path}.children`);
      }
      if (children.length === 0) {
        fail(`A group must contain at least one condition.`, `${path}.children`);
      }
      if (children.length > 50) {
        fail(`A group may contain at most 50 conditions.`, `${path}.children`);
      }
      return {
        type: "group",
        logic,
        children: children.map((c, i) =>
          normaliseConditions(c, `${path}.children[${i}]`, depth + 1),
        ),
      };
    }
    case "field":
      return normaliseField(input, path);
    case "date":
      return normaliseDate(input, path);
    case "duration":
      return normaliseDuration(input, path);
    case "product":
    case "product_group":
      return normaliseProduct(input, path);
    default:
      fail(
        `Unknown condition type ${JSON.stringify(type)}. ` +
          `Expected one of: group, field, date, duration, product, product_group.`,
        `${path}.type`,
      );
  }
}

/** Depth of the deepest node — used to reject pathological nesting. */
export function conditionDepth(c: Condition): number {
  return c.type === "group" ? 1 + Math.max(...c.children.map(conditionDepth)) : 1;
}

// ---------------------------------------------------------------------------
// Human-readable descriptions (rule cards, notification bodies, CSV headers)
// ---------------------------------------------------------------------------

const FIELD_LABELS: Record<ScalarField, string> = {
  number: "Reference number",
  subject: "Subject",
  description: "Description",
  reference: "Reference",
  state: "Lifecycle state",
  state_name: "Lifecycle state",
  status: "Status",
  status_name: "Status",
  member_id: "Customer id",
  member_name: "Customer",
  project_id: "Project id",
  project_name: "Project",
  venue_id: "Venue id",
  venue_name: "Venue",
  owned_by: "Owner id",
  owner_name: "Owner",
  store_id: "Store id",
  is_work_order: "Work Order",
  charge_total: "Charge total",
  chargeable_days: "Chargeable days",
  duration_minutes: "Duration (minutes)",
  tag_list: "Tag",
};

const OP_LABELS: Record<ScalarOp, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  not_contains: "does not contain",
  in: "is one of",
  not_in: "is none of",
  gt: "is greater than",
  gteq: "is at least",
  lt: "is less than",
  lteq: "is at most",
  is_empty: "is empty",
  is_not_empty: "is not empty",
};

const DATE_OP_LABELS: Record<DateOp, string> = {
  before: "is before",
  after: "is after",
  on_or_before: "is on or before",
  on_or_after: "is on or after",
  between: "is between",
  in_scope: "falls within",
};

const DURATION_OP_LABELS: Record<DurationOp, string> = {
  lt: "is under",
  lteq: "is at most",
  gt: "is over",
  gteq: "is at least",
  eq: "is exactly",
};

/** A short, human-readable rendering of a single node. */
export function describeCondition(c: Condition, timeZone = "UTC"): string {
  switch (c.type) {
    case "group": {
      const parts = c.children.map((child) => describeCondition(child, timeZone));
      const joined = parts.join(c.logic === "AND" ? " AND " : " OR ");
      return parts.length > 1 ? `(${joined})` : joined;
    }
    case "field": {
      const label = FIELD_LABELS[c.field] ?? c.field;
      if (c.op === "is_empty" || c.op === "is_not_empty") return `${label} ${OP_LABELS[c.op]}`;
      if (c.op === "in" || c.op === "not_in") {
        return `${label} ${OP_LABELS[c.op]} [${(c.value as Array<string | number>).join(", ")}]`;
      }
      return `${label} ${OP_LABELS[c.op]} ${String(c.value)}`;
    }
    case "date": {
      const label = FIELD_LABELS[c.field as ScalarField] ?? humanDateField(c.field);
      if (c.op === "in_scope" && c.scope) {
        return `${label} ${DATE_OP_LABELS[c.op]} ${c.scope.replace(/_/g, " ")}`;
      }
      if (c.op === "between") {
        return `${label} ${DATE_OP_LABELS[c.op]} ${c.value} and ${c.valueTo}`;
      }
      return `${label} ${DATE_OP_LABELS[c.op]} ${c.value}`;
    }
    case "duration": {
      const what =
        c.scope === "stages"
          ? `an extended-scheduler stage (${c.quantifier === "any" ? "any" : "all"})`
          : "the total duration";
      return `${what} ${DURATION_OP_LABELS[c.op]} ${c.value} ${c.unit}`;
    }
    case "product":
      return c.op === "name_contains"
        ? `a line item whose product name contains "${c.value}"`
        : `${c.op === "has" ? "contains" : "does not contain"} product #${c.productId}`;
    case "product_group":
      return c.op === "name_contains"
        ? `a line item in a product group whose name contains "${c.value}"`
        : `${c.op === "has" ? "contains" : "does not contain"} a product in group #${c.productGroupId}`;
  }
}

function humanDateField(f: DateField): string {
  const base = f.replace(/_(starts|ends)_at$/, "").replace(/_at$/, "");
  const suffix = f.endsWith("_starts_at") ? " start" : f.endsWith("_ends_at") ? " end" : "";
  return `${base.replace(/_/g, " ")}${suffix}`;
}
