/**
 * Turn a flat opportunity item list into the structure a person sees in
 * Current RMS: Title groups (nested by `path`) containing product lines, plus
 * a second view grouped by Product Group.
 *
 * The API's `path` values are zero-padded (`0001`, `0001-0002`, `0002-0001`),
 * so lexical ordering and simple prefix matching reproduce the tree exactly.
 * Rows with no `item_type` are heading rows; rows with `item_type = Product`
 * are the actual products. TextItem / service rows are kept as separate note
 * lines so nothing silently disappears.
 */
import type { ItemRow } from "../monitoring/evaluate.js";

export interface TreeProduct {
  id: number;
  name: string;
  quantity: number | null;
  chargeTotal: number | null;
  productId: number | null;
  productGroupId: number | null;
  productGroupName: string | null;
  path: string | null;
  kind: "product" | "note";
}

export interface TitleGroup {
  id: number | null;
  title: string;
  path: string;
  depth: number;
  children: TitleGroup[];
  products: TreeProduct[];
}

export interface ProductGroupSummary {
  productGroupId: number | null;
  name: string;
  products: Array<TreeProduct & { titleGroup: string }>;
  chargeTotal: number;
}

export interface ItemTreeView {
  /** Nested Title groups, mirroring the quote's table of contents. */
  tree: TitleGroup[];
  /** The same products seen through the Product Group lens. */
  byProductGroup: ProductGroupSummary[];
  totals: { products: number; notes: number; titleGroups: number; chargeTotal: number };
}

type ExtendedItem = Partial<ItemRow> & {
  name: string | null;
  path?: string | null;
  quantity?: number | null;
  charge_total?: number | null;
  product_group_name?: string | null;
};

/** Build both views from the rows returned by the opportunity-items query. */
export function buildItemTree(items: ExtendedItem[]): ItemTreeView {
  const sorted = [...items].sort((a, b) =>
    String(a.path ?? "").localeCompare(String(b.path ?? "")),
  );

  const nodes = new Map<string, TitleGroup>();
  const roots: TitleGroup[] = [];

  for (const item of sorted) {
    const path = String(item.path ?? "");
    if (!path) continue;
    const isTitle = item.item_type == null;
    if (isTitle) {
      const segments = path.split("-");
      const node: TitleGroup = {
        id: item.id ?? null,
        title: item.name ?? "Untitled group",
        path,
        depth: segments.length - 1,
        children: [],
        products: [],
      };
      nodes.set(path, node);
      const parentPath = segments.slice(0, -1).join("-");
      const parent = nodes.get(parentPath);
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
  }

  const productRows: Array<TreeProduct & { titleGroup: string }> = [];
  let notes = 0;
  for (const item of sorted) {
    if (item.item_type == null) continue;
    const isProduct = item.item_type === "Product";
    const path = String(item.path ?? "");
    let titleGroup = "Other items";
    let best = "";
    for (const candidate of nodes.keys()) {
      if (path.startsWith(`${candidate}-`) && candidate.length > best.length) best = candidate;
    }
    if (best) titleGroup = nodes.get(best)?.title ?? titleGroup;

    const row: TreeProduct & { titleGroup: string } = {
      id: item.id ?? 0,
      name: item.name ?? "Unnamed item",
      quantity: item.quantity ?? null,
      chargeTotal: item.charge_total ?? null,
      productId: item.product_id ?? null,
      productGroupId: item.product_group_id ?? null,
      productGroupName: item.product_group_name ?? null,
      path: item.path ?? null,
      kind: isProduct ? "product" : "note",
      titleGroup,
    };
    productRows.push(row);
    if (!isProduct) notes++;
    else {
      const target = best ? nodes.get(best) : undefined;
      if (target) target.products.push(row);
      else roots.push({
        id: null,
        title: "Other items",
        path: "__other__",
        depth: 0,
        children: [],
        products: [row],
      });
    }
  }

  // Merge duplicate synthetic roots (one per unparented product).
  const otherNodes = roots.filter((r) => r.path === "__other__");
  if (otherNodes.length > 1) {
    const merged = otherNodes[0];
    for (const extra of otherNodes.slice(1)) merged.products.push(...extra.products);
    roots.splice(1, roots.length - 1);
  }

  const grouped = new Map<string, ProductGroupSummary>();
  for (const row of productRows) {
    if (row.kind !== "product") continue;
    const key = String(row.productGroupId ?? "none");
    let group = grouped.get(key);
    if (!group) {
      group = {
        productGroupId: row.productGroupId,
        name: row.productGroupName ?? "Unassigned",
        products: [],
        chargeTotal: 0,
      };
      grouped.set(key, group);
    }
    group.products.push(row);
    group.chargeTotal += row.chargeTotal ?? 0;
  }
  const byProductGroup = Array.from(grouped.values()).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  // Text/heading lines are not products, but a department head still needs to
  // see them. Give them their own section instead of hiding them.
  const noteRows = productRows.filter((p) => p.kind === "note");
  if (noteRows.length) {
    byProductGroup.push({
      productGroupId: null,
      name: "Text items",
      products: noteRows,
      chargeTotal: 0,
    });
  }

  return {
    tree: roots,
    byProductGroup,
    totals: {
      products: productRows.filter((p) => p.kind === "product").length,
      notes,
      titleGroups: nodes.size,
      chargeTotal: productRows.reduce((s, p) => s + (p.chargeTotal ?? 0), 0),
    },
  };
}

/** Count products in a tree (recursive; used by the UI summary). */
export function countProducts(groups: TitleGroup[]): number {
  return groups.reduce(
    (n, g) => n + g.products.length + countProducts(g.children),
    0,
  );
}
