/**
 * Shareable addresses for pages and jobs, kept after the "#" so the path
 * (/ or /local-login, which decides Clerk vs local sign-in) never changes and
 * the server needs no extra routes:
 *
 *   /local-login#/work-orders            → Work Orders page
 *   /local-login#/work-orders/job/68555  → Work Orders with job 68555 open
 */
export interface Route { page: string | null; job: number | null }

export const slugOf = (page: string) => page.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function readRoute(pages: readonly string[], hash = window.location.hash): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const page = pages.find((p) => slugOf(p) === parts[0]) ?? null;
  const job = parts[1] === "job" && /^\d+$/.test(parts[2] ?? "") ? Number(parts[2]) : null;
  return { page, job };
}

export function hrefFor(page: string, job?: number | null): string {
  return `#/${slugOf(page)}${job != null ? `/job/${job}` : ""}`;
}

/** Change the address; push = a new Back-button step, otherwise replace. */
export function writeRoute(page: string, job: number | null, push: boolean): void {
  const next = hrefFor(page, job);
  if (window.location.hash === next) return;
  const url = `${window.location.pathname}${window.location.search}${next}`;
  if (push) window.history.pushState(null, "", url); else window.history.replaceState(null, "", url);
}

/** Full link to a job on the current page, for copying and sharing. */
export function jobLink(id: number): string {
  const current = window.location.hash.replace(/^#\/?/, "").split("/")[0] || "opportunities";
  return `${window.location.origin}${window.location.pathname}#/${current}/job/${id}`;
}
