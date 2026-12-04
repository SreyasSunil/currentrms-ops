/**
 * Monitoring rules: persistence, evaluation, and match-diffing.
 *
 * A rule is a condition tree plus an optional date window. Evaluating a rule
 * is a local, read-only operation over the SQLite copy of Current RMS — the
 * engine never calls the API.
 *
 * What "evaluation" produces, and why:
 *
 *   - the set of opportunities that currently **match** (drives the
 *     Monitoring Rules page and the rule's match count),
 *   - how many were **unavailable** (data missing — shown separately so a
 *     rule can never look healthy just because its inputs are absent),
 *   - the **diff** against the previous evaluation, which is the only thing
 *     that raises a notification. Re-evaluating a stable rule is silent.
 *
 * The date window (`date_scope` / `date_from` / `date_to`) is applied as an
 * extra root-level AND on `starts_at`, so it narrows *which* opportunities a
 * rule looks at without having to be repeated inside every condition tree.
 */
import { all, get, run, transaction, getSetting, setSetting } from "../db/index.js";
import { insertNotification } from "../db/notifications.js";
import { resolveDateScope, type DateScope } from "../domain/duration.js";
import {
  ConditionError,
  DATE_FIELDS,
  SCALAR_FIELDS,
  describeCondition,
  normaliseConditions,
  type Condition,
  type ConditionDateScope,
} from "./conditions.js";
import {
  contextFor,
  evaluateCondition,
  type DatasetLike,
  type Evaluation,
  type ItemRow,
  type OpportunityRow,
  type ProductInfo,
} from "./evaluate.js";

export { ConditionError, contextFor };

// ---------------------------------------------------------------------------
// Row shape & columns
// ---------------------------------------------------------------------------

export interface RuleRow {
  id: number;
  name: string;
  description: string | null;
  conditions: string;
  logic: string;
  date_scope: string;
  date_from: string | null;
  date_to: string | null;
  active: number;
  created_at: string;
  updated_at: string;
  last_evaluated_at: string | null;
  last_match_count: number;
}

export interface MonitoringRule {
  id: number;
  name: string;
  description: string | null;
  /** Normalised condition tree (JSON-parsed). */
  conditions: Condition;
  logic: "AND" | "OR";
  dateScope: ConditionDateScope;
  dateFrom: string | null;
  dateTo: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastEvaluatedAt: string | null;
  lastMatchCount: number;
}

/**
 * Columns needed to evaluate any supported condition — deliberately excludes
 * `raw`, which is the full API payload and would dominate memory.
 */
export const EVAL_COLUMNS: readonly string[] = Array.from(
  new Set([
    "id",
    "items_fetched",
    "first_seen_at",
    "last_seen_at",
    ...Object.keys(SCALAR_FIELDS),
    ...DATE_FIELDS,
  ]),
);

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

function parseTree(json: string, path: string): Condition {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ConditionError("Stored condition tree is not valid JSON.", path);
  }
  return normaliseConditions(raw, path);
}

export function toRule(row: RuleRow): MonitoringRule {
  const conditions = parseTree(row.conditions, "conditions");
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    conditions,
    logic: conditions.type === "group" ? conditions.logic : "AND",
    dateScope: (row.date_scope as ConditionDateScope) ?? "all",
    dateFrom: row.date_from,
    dateTo: row.date_to,
    active: row.active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastEvaluatedAt: row.last_evaluated_at,
    lastMatchCount: row.last_match_count,
  };
}

/**
 * The tree actually evaluated: the rule's conditions, ANDed with the rule's
 * date window when one is set.
 */
export function effectiveCondition(rule: MonitoringRule): Condition {
  const window = dateWindowCondition(rule);
  if (!window) return rule.conditions;
  return { type: "group", logic: "AND", children: [window, rule.conditions] };
}

function dateWindowCondition(rule: MonitoringRule): Condition | null {
  if (rule.dateScope && rule.dateScope !== "all") {
    return { type: "date", field: "starts_at", op: "in_scope", scope: rule.dateScope };
  }
  if (rule.dateFrom && rule.dateTo) {
    return { type: "date", field: "starts_at", op: "between", value: rule.dateFrom, valueTo: rule.dateTo };
  }
  if (rule.dateFrom) {
    return { type: "date", field: "starts_at", op: "on_or_after", value: rule.dateFrom };
  }
  if (rule.dateTo) {
    return { type: "date", field: "starts_at", op: "on_or_before", value: rule.dateTo };
  }
  return null;
}

/** One-line summary of what a rule looks for (used in notifications/CSV). */
export function describeRule(rule: MonitoringRule, timeZone = "UTC"): string {
  const body = describeCondition(rule.conditions, timeZone);
  const window = dateWindowCondition(rule);
  return window
    ? `${body} AND ${describeCondition(window, timeZone)}`
    : body;
}

// ---------------------------------------------------------------------------
// CRUD (local rows only — never written back to Current RMS)
// ---------------------------------------------------------------------------

export interface RuleInput {
  name: string;
  description?: string | null;
  conditions: unknown;
  dateScope?: string | null;
  dateFrom?: string | null;
  dateTo?: string | null;
  active?: boolean;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkDay(value: string | null | undefined, field: string): string | null {
  if (value == null || value === "") return null;
  if (!DAY_RE.test(value)) {
    throw new ConditionError(`${field} must be YYYY-MM-DD.`, `rules.${field}`);
  }
  return value;
}

/** Validate untrusted input and return column values ready for SQL. */
function validate(input: RuleInput): {
  name: string;
  description: string | null;
  conditionsJson: string;
  logic: string;
  dateScope: ConditionDateScope;
  dateFrom: string | null;
  dateTo: string | null;
  active: number;
} {
  const name = String(input.name ?? "").trim();
  if (!name) throw new ConditionError("Rule name is required.", "rules.name");
  if (name.length > 200) throw new ConditionError("Rule name is too long (max 200).", "rules.name");

  const tree = normaliseConditions(input.conditions, "rules.conditions");

  const dateScope = (input.dateScope ?? "all") as ConditionDateScope;
  if (!["all", "today", "tomorrow", "next_7_days", "next_30_days", "this_week", "next_week"].includes(dateScope)) {
    throw new ConditionError(`Unknown date scope "${String(dateScope)}".`, "rules.dateScope");
  }
  if (dateScope === "all" && input.dateFrom == null && input.dateTo == null) {
    // "all" with no bounds means "no window" — the schema default.
  }
  const dateFrom = checkDay(input.dateFrom ?? null, "dateFrom");
  const dateTo = checkDay(input.dateTo ?? null, "dateTo");
  if (dateFrom && dateTo && dateTo < dateFrom) {
    throw new ConditionError("dateTo is before dateFrom.", "rules.dateTo");
  }
  if (dateScope !== "all" && (dateFrom || dateTo)) {
    throw new ConditionError(
      "Use either a relative date scope or an explicit from/to range, not both.",
      "rules.dateScope",
    );
  }

  const description =
    input.description == null ? null : String(input.description).slice(0, 1000);

  return {
    name,
    description,
    conditionsJson: JSON.stringify(tree),
    logic: tree.type === "group" ? tree.logic : "AND",
    dateScope,
    dateFrom,
    dateTo,
    active: input.active === false ? 0 : 1,
  };
}

export function listRules(includeInactive = true): MonitoringRule[] {
  const rows = all<RuleRow>(
    `SELECT * FROM monitoring_rules ${includeInactive ? "" : "WHERE active = 1"}
      ORDER BY name COLLATE NOCASE`,
  );
  return rows.map(toRule);
}

export function getRule(id: number): MonitoringRule | null {
  const row = get<RuleRow>("SELECT * FROM monitoring_rules WHERE id = ?", [id]);
  return row ? toRule(row) : null;
}

export function createRule(input: RuleInput): MonitoringRule {
  const v = validate(input);
  const now = new Date().toISOString();
  const res = run(
    `INSERT INTO monitoring_rules
       (name, description, conditions, logic, date_scope, date_from, date_to,
        active, created_at, updated_at, last_match_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [v.name, v.description, v.conditionsJson, v.logic, v.dateScope, v.dateFrom, v.dateTo, v.active, now, now],
  );
  const created = getRule(Number(res.lastInsertRowid));
  if (!created) throw new Error("Rule was created but could not be read back.");
  return created;
}

export function updateRule(id: number, input: RuleInput): MonitoringRule {
  if (!getRule(id)) throw new ConditionError(`No rule with id ${id}.`, "rules.id");
  const v = validate(input);
  run(
    `UPDATE monitoring_rules
        SET name = ?, description = ?, conditions = ?, logic = ?,
            date_scope = ?, date_from = ?, date_to = ?, active = ?, updated_at = ?
      WHERE id = ?`,
    [v.name, v.description, v.conditionsJson, v.logic, v.dateScope, v.dateFrom, v.dateTo, v.active, new Date().toISOString(), id],
  );
  const updated = getRule(id);
  if (!updated) throw new Error("Rule disappeared during update.");
  return updated;
}

export function deleteRule(id: number): boolean {
  // `rule_matches` cascades via its foreign key.
  return run("DELETE FROM monitoring_rules WHERE id = ?", [id]).changes > 0;
}

// ---------------------------------------------------------------------------
// Dataset
// ---------------------------------------------------------------------------

export interface EvaluationDataset extends DatasetLike {
  rows: OpportunityRow[];
  /** Line items keyed by opportunity id — only for opportunities fetched. */
  itemsById: Map<number, ItemRow[]>;
  products: Map<number, ProductInfo>;
}

/**
 * Load everything an evaluation run needs in a handful of queries.
 *
 * `timeZone`/`now` are injected so tests are deterministic and so the API can
 * evaluate "today" consistently across a whole batch.
 */
export function loadDataset(options: {
  timeZone: string;
  now?: Date;
  /** When set, only opportunities in these lifecycle states are evaluated. */
  allowedStates?: readonly number[];
  /** When set, only line items from these product groups are visible. */
  allowedProductGroups?: number[] | null;
}): EvaluationDataset {
  const rows = all<OpportunityRow>(`SELECT ${EVAL_COLUMNS.join(", ")} FROM opportunities`)
    .filter((r) => options.allowedStates == null || options.allowedStates.includes(Number(r.state)));

  const itemsById = new Map<number, ItemRow[]>();
  const items = all<ItemRow>(
    `SELECT id, opportunity_id, item_id, item_type, name, product_id, product_group_id,
            is_group, is_subtotal
       FROM opportunity_items`,
  );
  for (const item of items) {
    const oppId = item.opportunity_id;
    if (oppId == null) continue;
    const list = itemsById.get(oppId);
    if (list) list.push(item);
    else itemsById.set(oppId, [item]);
  }

  const products = new Map<number, ProductInfo>();
  for (const p of all<{
    id: number;
    name: string | null;
    product_group_id: number | null;
    product_group_name: string | null;
  }>("SELECT id, name, product_group_id, product_group_name FROM products")) {
    products.set(p.id, {
      name: p.name,
      product_group_id: p.product_group_id,
      product_group_name: p.product_group_name,
    });
  }

  // Department isolation: drop line items that belong to product groups the
  // caller is not allowed to see (text / ungrouped lines stay visible).
  // null *or omitted* = every group. Treating omitted as an empty allow-list
  // (the old `=== null` check) made the after-sync evaluation see zero jobs and
  // wipe every rule's matches.
  const allowedSet = options.allowedProductGroups == null
    ? null
    : new Set(options.allowedProductGroups);
  const visibleItem = (item: ItemRow): boolean => {
    if (allowedSet === null) return true;
    if (item.item_type !== "Product" || item.product_id == null) return true;
    const gid = products.get(item.product_id)?.product_group_id ?? item.product_group_id ?? null;
    if (gid == null) return true;
    if (allowedSet.has(gid)) return true;
    if (item.is_group || item.is_subtotal) return true;
    return false;
  };
  let rowsFinal = rows;
  if (allowedSet) {
    for (const [key, list] of itemsById) {
      const kept = list.filter(visibleItem);
      if (kept.length > 0) itemsById.set(key, kept);
      else itemsById.delete(key);
    }
    // Strict isolation (same rule as the API): an opportunity is in scope only
    // when it has at least one product line from an allowed group.
    rowsFinal = rows.filter((r) => {
      const items = itemsById.get(Number(r.id));
      if (!items) return false;
      return items.some((it) => {
        if (it.item_type !== "Product" || it.product_id == null) return false;
        const gid = products.get(it.product_id)?.product_group_id ?? it.product_group_id ?? null;
        return gid != null && allowedSet.has(gid);
      });
    });
  }

  return { rows: rowsFinal, itemsById, products, timeZone: options.timeZone, now: options.now ?? new Date() };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export interface RuleMatchResult {
  ruleId: number;
  ruleName: string;
  matchedIds: number[];
  /** Ids that match now but did not at the previous evaluation. */
  newIds: number[];
  /** Ids that matched before and do not now. */
  droppedIds: number[];
  unavailableCount: number;
  unavailableSample: string[];
  evaluatedAt: string;
}

export interface EvaluationOptions {
  /**
   * Persist matches, timestamps and notifications. `false` = dry run, which
   * the "preview" and tests use.
   */
  persist?: boolean;
  /**
   * Raise "new match" / "no longer matching" notifications (default true).
   * false when rebuilding stored matches, e.g. after a data repair, so people
   * aren't flooded with notices for matches that were never really new.
   */
  notify?: boolean;
}

function evaluateTree(
  rule: MonitoringRule,
  dataset: EvaluationDataset,
): { matchedIds: number[]; unavailable: Array<{ id: number; reason: string }> } {
  const tree = effectiveCondition(rule);
  const matchedIds: number[] = [];
  const unavailable: Array<{ id: number; reason: string }> = [];

  for (const row of dataset.rows) {
    const ctx = contextFor(dataset, row);
    const result: Evaluation = evaluateCondition(tree, ctx);
    if (result.outcome === "matched") matchedIds.push(Number(row.id));
    else if (result.outcome === "unavailable") {
      unavailable.push({ id: Number(row.id), reason: result.reason ?? "No reason given." });
    }
  }
  return { matchedIds, unavailable };
}

/** Evaluate one rule, optionally persisting the diff and notifications. */
export function evaluateRule(
  rule: MonitoringRule,
  dataset: EvaluationDataset,
  options: EvaluationOptions = {},
): RuleMatchResult {
  const persist = options.persist !== false;
  const { matchedIds, unavailable } = evaluateTree(rule, dataset);

  const previous = new Set(
    all<{ opportunity_id: number }>(
      "SELECT opportunity_id FROM rule_matches WHERE rule_id = ?",
      [rule.id],
    ).map((r) => r.opportunity_id),
  );
  const nowSet = new Set(matchedIds);
  const newIds = matchedIds.filter((id) => !previous.has(id));
  const droppedIds = Array.from(previous).filter((id) => !nowSet.has(id));

  const evaluatedAt = new Date().toISOString();
  const unavailableSample = unavailable
    .slice(0, 5)
    .map((u) => `#${u.id}: ${u.reason}`);

  if (persist) {
    transaction(() => {
      persistMatches(rule.id, matchedIds, previous, evaluatedAt);
      run(
        "UPDATE monitoring_rules SET last_evaluated_at = ?, last_match_count = ? WHERE id = ?",
        [evaluatedAt, matchedIds.length, rule.id],
      );
      if (options.notify !== false) raiseNotifications(rule, dataset, newIds, droppedIds);
    });
  }

  return {
    ruleId: rule.id,
    ruleName: rule.name,
    matchedIds,
    newIds,
    droppedIds,
    unavailableCount: unavailable.length,
    unavailableSample,
    evaluatedAt,
  };
}

function persistMatches(
  ruleId: number,
  matchedIds: number[],
  previous: ReadonlySet<number>,
  nowIso: string,
): void {
  const keep = new Set(matchedIds);
  for (const id of previous) {
    if (!keep.has(id)) {
      run("DELETE FROM rule_matches WHERE rule_id = ? AND opportunity_id = ?", [ruleId, id]);
    }
  }
  for (const id of matchedIds) {
    if (previous.has(id)) {
      run(
        "UPDATE rule_matches SET last_seen_at = ? WHERE rule_id = ? AND opportunity_id = ?",
        [nowIso, ruleId, id],
      );
    } else {
      run(
        `INSERT INTO rule_matches (rule_id, opportunity_id, first_seen_at, last_seen_at, notified)
         VALUES (?, ?, ?, ?, 1)`,
        [ruleId, id, nowIso, nowIso],
      );
    }
  }
}

function label(dataset: EvaluationDataset, id: number): string {
  const row = dataset.rows.find((r) => Number(r.id) === id);
  if (!row) return `#${id}`;
  const number = row.number != null && row.number !== "" ? String(row.number) : `#${id}`;
  const subject = row.subject != null && row.subject !== "" ? String(row.subject) : "";
  return subject ? `${number} — ${subject}` : number;
}

function raiseNotifications(
  rule: MonitoringRule,
  dataset: EvaluationDataset,
  newIds: number[],
  droppedIds: number[],
): void {
  if (newIds.length) {
    insertNotification({
      type: "rule_new_match",
      ruleId: rule.id,
      opportunityId: newIds.length === 1 ? newIds[0] : null,
      opportunityIds: newIds,
      title: `${rule.name}: ${newIds.length} new match${newIds.length === 1 ? "" : "es"}`,
      body: newIds.slice(0, 20).map((id) => label(dataset, id)).join("\n"),
    });
  }
  if (droppedIds.length) {
    insertNotification({
      type: "rule_no_longer_matching",
      ruleId: rule.id,
      opportunityId: droppedIds.length === 1 ? droppedIds[0] : null,
      opportunityIds: droppedIds,
      title: `${rule.name}: ${droppedIds.length} no longer match${droppedIds.length === 1 ? "es" : ""}`,
      body: droppedIds.slice(0, 20).map((id) => label(dataset, id)).join("\n"),
    });
  }
}

/**
 * Evaluate every active rule against one shared dataset.
 *
 * Loading once matters: the dataset is the expensive part (all opportunities,
 * their items, and the product catalogue), and rules are usually numerous.
 */
export function evaluateAllRules(
  dataset: EvaluationDataset,
  options: EvaluationOptions = {},
): RuleMatchResult[] {
  return listRules()
    .filter((r) => r.active)
    .map((rule) => evaluateRule(rule, dataset, options));
}

/** Convenience wrapper that loads the dataset itself. */
export function evaluateAllRulesFresh(options: {
  timeZone: string;
  now?: Date;
  allowedStates?: readonly number[];
  allowedProductGroups?: number[] | null;
} & EvaluationOptions): RuleMatchResult[] {
  const dataset = loadDataset({ timeZone: options.timeZone, now: options.now, allowedStates: options.allowedStates, allowedProductGroups: options.allowedProductGroups });
  return evaluateAllRules(dataset, options);
}

/** Run a single rule by id (the "Run now" button). */
export function evaluateRuleById(
  id: number,
  options: { timeZone: string; now?: Date; allowedStates?: readonly number[]; allowedProductGroups?: number[] | null } & EvaluationOptions,
): RuleMatchResult | null {
  const rule = getRule(id);
  if (!rule) return null;
  const dataset = loadDataset({
    timeZone: options.timeZone, now: options.now,
    allowedStates: options.allowedStates, allowedProductGroups: options.allowedProductGroups,
  });
  return evaluateRule(rule, dataset, options);
}

// ---------------------------------------------------------------------------
// Match queries (drives the rule detail panel)
// ---------------------------------------------------------------------------

export interface RuleMatchRow {
  opportunity_id: number;
  first_seen_at: string;
  last_seen_at: string;
}

export function listRuleMatches(ruleId: number): RuleMatchRow[] {
  return all<RuleMatchRow>(
    `SELECT opportunity_id, first_seen_at, last_seen_at
       FROM rule_matches WHERE rule_id = ? ORDER BY last_seen_at DESC`,
    [ruleId],
  );
}

/** Resolve a relative scope against a zone — re-exported for the API layer. */
export function scopeToRange(scope: DateScope, timeZone: string, now = new Date()) {
  return resolveDateScope(scope, timeZone, now);
}

/**
 * First-run rule templates, written in the language the team uses.
 *
 * These are ordinary local rules — editable, disableable and deletable. They
 * exist so a new user sees useful monitoring immediately instead of an empty
 * form asking them to invent field names and numeric IDs.
 */
export function seedDefaultRules(): number {
  if (getSetting("defaults_seeded") === "1") return 0;
  const templates: RuleInput[] = [
    {
      name: "Jobs with IT products",
      description: "Any job whose line items include a product from the IT product group.",
      conditions: {
        type: "group", logic: "AND",
        children: [{ type: "product_group", op: "name_contains", value: "IT" }],
      },
      dateScope: "all",
    },
    {
      name: "Jobs with Audio products",
      description: "Any job using equipment from the Audio product group.",
      conditions: {
        type: "group", logic: "AND",
        children: [{ type: "product_group", op: "name_contains", value: "Audio" }],
      },
      dateScope: "all",
    },
    {
      name: "Jobs with Lighting products",
      description: "Any job using equipment from the Lighting product group.",
      conditions: {
        type: "group", logic: "AND",
        children: [{ type: "product_group", op: "name_contains", value: "Lighting" }],
      },
      dateScope: "all",
    },
    {
      name: "Work Orders this week",
      description: "Jobs that reached Order state and start this week.",
      conditions: {
        type: "group", logic: "AND",
        children: [{ type: "field", field: "state", op: "eq", value: 3 }],
      },
      dateScope: "this_week",
    },
    {
      name: "Jobs starting tomorrow",
      description: "Everything scheduled to start tomorrow.",
      conditions: {
        type: "group", logic: "AND",
        children: [{ type: "date", field: "starts_at", op: "in_scope", scope: "tomorrow" }],
      },
      dateScope: "all",
    },
  ];

  let created = 0;
  transaction(() => {
    for (const t of templates) {
      createRule(t);
      created++;
    }
    setSetting("defaults_seeded", "1");
  });
  return created;
}
