import { useState } from "react";
import type { ProductGroupSummary, TreeProduct } from "./types";

/** All products in a group, with a search box and collapsible sections. */
function GroupCard({ group }: { group: ProductGroupSummary }) {
  const [open, setOpen] = useState(group.products.length <= 12);
  const [query, setQuery] = useState("");
  const isNotes = group.name === "Text items";

  const matches = query.trim()
    ? group.products.filter((p) =>
        `${p.name} ${p.titleGroup}`.toLowerCase().includes(query.trim().toLowerCase()))
    : group.products;
  const shown = open || query.trim() ? matches : matches.slice(0, 8);
  const hidden = matches.length - shown.length;

  return (
    <div className="group-card">
      <div className="group-card-head">
        <button type="button" className="group-toggle" onClick={() => setOpen((v) => !v)}
          aria-expanded={open}>
          <span className="chevron">{open ? "▾" : "▸"}</span>
          <strong>{group.name}</strong>
        </button>
        <span>{isNotes ? `${group.products.length} lines` : `${group.products.length} products`}</span>
      </div>
      {group.products.length > 8 && (
        <div className="group-search">
          <input value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={`Find in ${group.name}…`} aria-label={`Search products in ${group.name}`} />
        </div>
      )}
      <ul className="product-list compact">
        {shown.map((p: TreeProduct) => (
          <li key={p.id}>
            <span className="product-name" title={p.name}>{p.name}</span>
            <span className="muted title-group" title={p.titleGroup}>in {p.titleGroup}</span>
            <span className="qty">× {p.quantity ?? 1}</span>
          </li>
        ))}
        {hidden > 0 && (
          <li>
            <button type="button" className="link" onClick={() => setOpen(true)}>
              Show {hidden} more in {group.name}
            </button>
          </li>
        )}
        {matches.length === 0 && <li className="muted">No products match “{query}”.</li>}
      </ul>
    </div>
  );
}

export default function ProductGroupsView({ groups }: { groups: ProductGroupSummary[] }) {
  return (
    <div className="group-summary">
      {groups.map((g) => <GroupCard key={String(g.productGroupId)} group={g} />)}
    </div>
  );
}
