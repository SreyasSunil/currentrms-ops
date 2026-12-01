/**
 * Per-request data visibility: which opportunities and line items a user may see.
 *
 * Every endpoint that returns opportunity data goes through `visibilityFor`, so
 * the lifecycle-state rule (work orders vs quotations) and department isolation
 * (product groups) are applied the same way everywhere.
 *
 * Department isolation is strict: a restricted user sees an opportunity only
 * when it contains at least one product line from one of their groups. An
 * opportunity whose items have not been fetched yet is therefore hidden from
 * restricted users until the item sync reaches it.
 */
import { all } from "../db/index.js";
import { allowedProductGroups, allowedStates, isSuperAdmin, type User } from "./index.js";

export interface Visibility {
  /** True when nothing is filtered (super admin, or all states and all groups). */
  unrestricted: boolean;
  states: ReadonlySet<number>;
  /** null = every product group. */
  groups: ReadonlySet<number> | null;
  canSee(row: { id?: unknown; state?: unknown }): boolean;
  /**
   * Whether a single line item is visible. `groupId` should be the product's
   * group (falling back to the item's own group id).
   */
  itemVisible(item: { item_type?: unknown; product_id?: unknown; is_group?: unknown; is_subtotal?: unknown }, groupId: unknown): boolean;
}

/** Opportunity ids containing at least one product line from the given groups. */
export function opportunityIdsForGroups(groups: readonly number[]): Set<number> {
  if (groups.length === 0) return new Set();
  const rows = all<{ opportunity_id: number | null }>(
    `SELECT DISTINCT i.opportunity_id AS opportunity_id
       FROM opportunity_items i
       LEFT JOIN products p ON p.id = i.product_id
      WHERE i.item_type = 'Product'
        AND COALESCE(p.product_group_id, i.product_group_id) IN (${groups.map(() => "?").join(",")})`,
    [...groups],
  );
  const ids = new Set<number>();
  for (const r of rows) if (r.opportunity_id != null) ids.add(Number(r.opportunity_id));
  return ids;
}

export function visibilityFor(user?: User | null): Visibility {
  const superAdmin = isSuperAdmin(user);
  const states = new Set(allowedStates(user));
  const groupList = superAdmin ? null : allowedProductGroups(user);
  const groups = groupList === null ? null : new Set(groupList);
  const oppIds = groupList === null ? null : opportunityIdsForGroups(groupList);
  // The local store only holds Quotations (2) and Orders (3).
  const allStates = states.has(2) && states.has(3);
  const unrestricted = superAdmin || (groups === null && allStates);

  return {
    unrestricted,
    states,
    groups,
    canSee(row) {
      if (superAdmin) return true;
      if (!states.has(Number(row.state))) return false;
      if (oppIds && !oppIds.has(Number(row.id))) return false;
      return true;
    },
    itemVisible(item, groupId) {
      if (groups === null) return true;
      if (item.item_type !== "Product" || item.product_id == null) return true;
      if (Number(item.is_group) === 1 || Number(item.is_subtotal) === 1) return true;
      if (groupId == null) return true;
      return groups.has(Number(groupId));
    },
  };
}
