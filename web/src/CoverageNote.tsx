import { api } from "./api";
import { useLoad } from "./hooks";
import type { ItemsCoverage, Meta } from "./types";

/**
 * Line items are synced gradually (newest jobs first), so anything built on
 * products — usage counts, product-group rules, department-restricted views —
 * is partial until every job has its items. Hidden once coverage is complete.
 */
export function ItemsCoverageNote({ coverage }: { coverage?: ItemsCoverage | null }) {
  if (!coverage || coverage.total === 0 || coverage.fetched >= coverage.total) return null;
  const pct = Math.floor((coverage.fetched / coverage.total) * 100);
  return (
    <p className="note coverage-note">
      <strong>Line items synced for {coverage.fetched.toLocaleString()} of {coverage.total.toLocaleString()} jobs ({pct}%).</strong>{" "}
      Product usage, product-group rules and department-restricted views only include those jobs.
      Older jobs are filled in a little more with every sync (newest first).
    </p>
  );
}

/** Same note for pages whose own endpoint doesn't report coverage. */
export function GlobalItemsCoverageNote() {
  const { data } = useLoad(() => api<Meta>("/meta"), []);
  return <ItemsCoverageNote coverage={data?.itemsCoverage} />;
}
