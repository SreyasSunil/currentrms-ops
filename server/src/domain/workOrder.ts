/**
 * ---------------------------------------------------------------------------
 * What a "Work Order" is in this application
 * ---------------------------------------------------------------------------
 *
 * Current RMS has **no Work Order entity**. This was verified before building:
 *   - the Help Centre returns zero results for "work orders"
 *   - the webhook subject list (Activity, Discussion, Invoice, Item, Member,
 *     Opportunity, PO, Project, Quarantine, RateDefinition, StockLevel)
 *     contains no work-order subject
 *   - the API reference lists no `/work_orders` endpoint
 *
 * Per the project owner's instruction, **a Work Order is an Opportunity whose
 * `state` is `Order`** (`state === 3`). In Current RMS the lifecycle is:
 *
 *     Inquiry (0) → Draft (1) → Quotation (2) → Order (3)
 *
 * reached via `GET /opportunities/{id}/convert_to_order`.
 *
 * Consequences of this definition (kept explicit so nothing is silently
 * inferred):
 *   - A Work Order *is* an Opportunity, so "a Work Order inside an Opportunity"
 *     is not a thing. The duration filters below therefore operate on one of
 *     two measurable spans, chosen by `DurationScope`:
 *
 *       • `total`   — the opportunity's own `starts_at → ends_at` span.
 *                     This is the default and what the Work Order duration
 *                     column shows.
 *       • `stages`  — the extended-scheduler stages (Prep, Load, Deliver,
 *                     Setup, In Use, Take Down, Pickup, Unload, De-prep), each
 *                     of which has real `_starts_at` / `_ends_at` fields on the
 *                     opportunity. This is where the spec's "ANY work order vs
 *                     ALL work orders" selector becomes meaningful: ANY/ALL
 *                     refers to the set of populated stages.
 *
 *     When `stages` is selected but an opportunity has no populated stage
 *     dates, the result is reported as *unavailable* rather than matched or
 *     unmatched — we do not invent data.
 *
 *   - Product / product-group conditions attach to the Opportunity's line
 *     items (`/opportunities/{id}/opportunity_items`), whose `item_id` points
 *     at a Product carrying `product_group_id`. Product groups are therefore
 *     **derived**, never read off the opportunity directly.
 */
import type { CrmOpportunity } from "../crm/types.js";
import { OPPORTUNITY_STATE } from "../crm/types.js";
import { durationMs, type DurationUnit } from "./duration.js";

/** An Opportunity counts as a Work Order when it has reached the Order state. */
export function isWorkOrder(opp: Pick<CrmOpportunity, "state">): boolean {
  return Number(opp.state) === OPPORTUNITY_STATE.Order;
}

/** The label we show for an opportunity's lifecycle stage. */
export function stateLabel(state: unknown): string {
  // `Number(null)` is 0, which would wrongly render as "Inquiry" — guard first.
  if (state === null || state === undefined || state === "") return "Unknown";
  const n = Number(state);
  if (!Number.isInteger(n)) return "Unknown";
  switch (n) {
    case OPPORTUNITY_STATE.Inquiry:
      return "Inquiry";
    case OPPORTUNITY_STATE.Draft:
      return "Draft";
    case OPPORTUNITY_STATE.Quotation:
      return "Quotation";
    case OPPORTUNITY_STATE.Order:
      return "Order";
    default:
      return "Unknown";
  }
}

/** Extended-scheduler stage definitions, in operational order. */
export interface SchedulerStage {
  key: string;
  label: string;
  startField: keyof CrmOpportunity;
  endField: keyof CrmOpportunity;
}

export const SCHEDULER_STAGES: SchedulerStage[] = [
  { key: "prep", label: "Prep", startField: "prep_starts_at", endField: "prep_ends_at" },
  { key: "load", label: "Load", startField: "load_starts_at", endField: "load_ends_at" },
  { key: "deliver", label: "Delivery", startField: "deliver_starts_at", endField: "deliver_ends_at" },
  { key: "setup", label: "Setup", startField: "setup_starts_at", endField: "setup_ends_at" },
  { key: "show", label: "In Use", startField: "show_starts_at", endField: "show_ends_at" },
  { key: "takedown", label: "Take Down", startField: "takedown_starts_at", endField: "takedown_ends_at" },
  { key: "collect", label: "Pickup", startField: "collect_starts_at", endField: "collect_ends_at" },
  { key: "unload", label: "Unload", startField: "unload_starts_at", endField: "unload_ends_at" },
  { key: "deprep", label: "De-prep", startField: "deprep_starts_at", endField: "deprep_ends_at" },
];

export interface StageDuration {
  key: string;
  label: string;
  startAt: string | null;
  endAt: string | null;
  durationMs: number | null;
}

/**
 * Collect the populated scheduler stages for an opportunity.
 * Stages with a missing start or end are omitted (not reported as zero).
 */
export function schedulerStages(opp: CrmOpportunity): StageDuration[] {
  const out: StageDuration[] = [];
  for (const stage of SCHEDULER_STAGES) {
    const startAt = (opp[stage.startField] as string | null | undefined) ?? null;
    const endAt = (opp[stage.endField] as string | null | undefined) ?? null;
    const ms = durationMs(startAt, endAt);
    if (ms == null) continue;
    out.push({ key: stage.key, label: stage.label, startAt, endAt, durationMs: ms });
  }
  return out;
}

/** What span a duration condition should be evaluated against. */
export type DurationScope = "total" | "stages";

/** Whether ANY or ALL of the measured spans must satisfy the condition. */
export type DurationQuantifier = "any" | "all";

export interface DurationCondition {
  scope: DurationScope;
  quantifier: DurationQuantifier;
  op: "lt" | "lteq" | "gt" | "gteq" | "eq";
  value: number;
  unit: DurationUnit;
}

export type DurationEvaluation =
  | { outcome: "matched" }
  | { outcome: "not_matched" }
  /** Not enough data to decide — surfaced as "unavailable", never guessed. */
  | { outcome: "unavailable"; reason: string };

/**
 * Evaluate a duration condition against an opportunity.
 *
 * Returns a three-valued result so the UI can distinguish "this genuinely does
 * not match" from "this opportunity has no usable dates", which is essential
 * for honest monitoring rules.
 */
export function evaluateDuration(
  opp: CrmOpportunity,
  condition: DurationCondition,
  meets: (ms: number, op: DurationCondition["op"], value: number, unit: DurationUnit) => boolean,
): DurationEvaluation {
  if (condition.scope === "stages") {
    const stages = schedulerStages(opp);
    if (stages.length === 0) {
      return {
        outcome: "unavailable",
        reason: "No extended-scheduler stage dates are populated on this opportunity.",
      };
    }
    const results = stages.map((s) => meets(s.durationMs as number, condition.op, condition.value, condition.unit));
    const any = results.some(Boolean);
    return condition.quantifier === "any"
      ? any
        ? { outcome: "matched" }
        : { outcome: "not_matched" }
      : results.every(Boolean)
        ? { outcome: "matched" }
        : { outcome: "not_matched" };
  }

  const ms = durationMs(opp.starts_at, opp.ends_at);
  if (ms == null) {
    return {
      outcome: "unavailable",
      reason: "Opportunity start and/or end date is not populated.",
    };
  }
  return meets(ms, condition.op, condition.value, condition.unit)
    ? { outcome: "matched" }
    : { outcome: "not_matched" };
}
