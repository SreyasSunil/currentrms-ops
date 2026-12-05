import { useEffect, useState } from "react";
import { api, canSeeValues, type AuthUser } from "./api";
import { dateTime, money, type Meta } from "./types";
import Drawer from "./Drawer";
import ProductGroupsView from "./ProductGroupsView";
import { SkeletonText } from "./Skeleton";
import { jobLink } from "./route";
import { toast } from "./experience/Toast";

async function copyJobLink(id: number) {
  const url = jobLink(id);
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied", { tone: "success", detail: "Anyone with access can open this job with it." });
  } catch {
    window.prompt("Copy this link:", url);
  }
}

// ---------------------------------------------------------------------------
// Shape of GET /opportunities/:id
// ---------------------------------------------------------------------------
export interface TreeProduct {
  id: number; name: string; quantity: number | null; chargeTotal: number | null;
  productGroupId: number | null; productGroupName: string | null; kind: "product" | "note";
  titleGroup: string;
}
export interface TitleGroup {
  id: number | null; title: string; path: string; depth: number;
  children: TitleGroup[]; products: TreeProduct[];
}
export interface ProductGroupSummary {
  productGroupId: number | null; name: string;
  products: TreeProduct[]; chargeTotal: number;
}
export interface OpportunityDetail {
  opportunity: {
    id: number; number: string | null; subject: string | null;
    member_name: string | null; state_name: string | null; charge_total: number | null;
    currency?: string | null; owner_name?: string | null; venue?: string | null;
    delivery_country?: string | null; reference?: string | null;
    starts_at: string | null; ends_at?: string | null; setup_starts_at?: string | null;
    show_starts_at?: string | null; takedown_starts_at?: string | null;
  };
  itemsFetched: boolean;
  groups: {
    tree: TitleGroup[]; byProductGroup: ProductGroupSummary[];
    totals: { products: number; notes: number; titleGroups: number; chargeTotal: number };
  };
}

const isAdminUser = (u: AuthUser) => u.role === "super_admin" || u.role === "admin";

/** Deep link to the job in Current RMS (read-only use: we never write back). */
function crmUrl(subdomain: string | null | undefined, id: number): string | null {
  return subdomain ? `https://${subdomain}.current-rms.com/opportunities/${id}` : null;
}

let metaPromise: Promise<Meta> | null = null;
/** The subdomain never changes while the app is open, so /meta is fetched once. */
function useSubdomain(): string | null {
  const [sub, setSub] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    metaPromise ??= api<Meta>("/meta");
    metaPromise.then((m) => { if (alive) setSub(m.subdomain); }).catch(() => { metaPromise = null; });
    return () => { alive = false; };
  }, []);
  return sub;
}

function TitleTree({ groups, depth = 0 }: { groups: TitleGroup[]; depth?: number }) {
  if (!groups.length) return <p className="muted">No title groups recorded.</p>;
  return (
    <div className="title-tree">
      {groups.map((g, i) => (
        <div key={`${g.path}-${i}`} className="title-node" style={{ marginLeft: depth * 16 }}>
          <div className="title-head">
            <span className="title-icon">{depth === 0 ? "▤" : "▸"}</span>
            <strong>{g.title}</strong>
            <span className="muted">{g.products.length} product{g.products.length === 1 ? "" : "s"}</span>
          </div>
          {g.products.length > 0 && (
            <ul className="product-list">
              {g.products.map((p) => (
                <li key={p.id}>
                  <span className="product-name">{p.name}</span>
                  <span className="muted">{p.quantity != null ? `× ${p.quantity}` : ""}</span>
                  <span className="group-chip">{p.productGroupName ?? "Unassigned"}</span>
                </li>
              ))}
            </ul>
          )}
          {g.children.length > 0 && <TitleTree groups={g.children} depth={depth + 1} />}
        </div>
      ))}
    </div>
  );
}

/** Header facts + line items of one job. */
export function DetailView({ detail, user }: { detail: OpportunityDetail; user: AuthUser }) {
  const [tab, setTab] = useState<"groups" | "titles">("groups");
  const subdomain = useSubdomain();
  const o = detail.opportunity;
  const link = crmUrl(subdomain, o.id);
  const facts: Array<[string, string]> = [
    ["Customer", o.member_name ?? "—"],
    ["Stage", o.state_name ?? "—"],
    ["Starts", dateTime(o.starts_at)],
    ["Ends", dateTime(o.ends_at ?? null)],
    ...(o.setup_starts_at ? [["Setup", dateTime(o.setup_starts_at)] as [string, string]] : []),
    ...(o.show_starts_at ? [["Show", dateTime(o.show_starts_at)] as [string, string]] : []),
    ...(o.takedown_starts_at ? [["De-rig", dateTime(o.takedown_starts_at)] as [string, string]] : []),
    ["Venue", [o.venue, o.delivery_country].filter(Boolean).join(", ") || "—"],
    ["Owner", o.owner_name ?? "—"],
    ...(o.reference ? [["Reference", o.reference] as [string, string]] : []),
    ...(canSeeValues(user) ? [["Value", money(o.charge_total, o.currency ?? "AED")] as [string, string]] : []),
  ];
  return (
    <div className="detail-panel">
      <div className="detail-head">
        <div>
          <code>{o.number ?? (isAdminUser(user) ? `#${o.id}` : "—")}</code>
          <h3>{o.subject ?? "Untitled job"}</h3>
        </div>
        <div className="detail-actions">
          <button type="button" className="btn small" onClick={() => void copyJobLink(o.id)}
            title="Copy a link that opens this job in the dashboard">Copy link</button>
          {link && (
            <a className="btn small" href={link} target="_blank" rel="noopener noreferrer">
              Open in Current RMS ↗
            </a>
          )}
        </div>
      </div>
      <dl className="detail-facts">
        {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {!detail.itemsFetched ? (
        <p className="note">
          Line items for this job haven't been synced yet. Items are fetched gradually, newest jobs first,
          so older jobs fill in over the next syncs.
        </p>
      ) : (
        <>
          <div className="detail-tabs">
            <button className={`btn small ${tab === "groups" ? "active" : ""}`} onClick={() => setTab("groups")}>
              By product group ({detail.groups.byProductGroup.length})
            </button>
            <button className={`btn small ${tab === "titles" ? "active" : ""}`} onClick={() => setTab("titles")}>
              By title group ({detail.groups.totals.titleGroups})
            </button>
          </div>
          {tab === "titles" ? <TitleTree groups={detail.groups.tree} /> : (
            <ProductGroupsView groups={detail.groups.byProductGroup} />
          )}
          {detail.groups.totals.notes > 0 && (
            <p className="note">{detail.groups.totals.notes} text/note line{detail.groups.totals.notes === 1 ? "" : "s"} omitted from product totals.</p>
          )}
        </>
      )}
    </div>
  );
}

/** Loads one job by id; renders skeleton, error or the detail view. */
export function OpportunityDetailLoader({ id, user }: { id: number; user: AuthUser }) {
  const [state, setState] = useState<{ id: number; data?: OpportunityDetail; error?: string } | null>(null);
  useEffect(() => {
    let alive = true;
    setState(null);
    api<OpportunityDetail>(`/opportunities/${id}`)
      .then((data) => { if (alive) setState({ id, data }); })
      .catch((e: unknown) => { if (alive) setState({ id, error: e instanceof Error ? e.message : String(e) }); });
    return () => { alive = false; };
  }, [id]);
  if (!state || state.id !== id) return <div className="detail-panel"><SkeletonText lines={6} /></div>;
  if (state.error) return <p className="error-box">{state.error}</p>;
  return <DetailView detail={state.data!} user={user} />;
}

/** Slide-over with one job's detail; used by every opportunity table. */
export default function OpportunityDrawer({ id, user, onClose }: {
  id: number | null; user: AuthUser; onClose: () => void;
}) {
  return (
    <Drawer open={id != null} onClose={onClose} title="Opportunity" subtitle="Dates, venue and the equipment on this job" wide>
      {id != null && <OpportunityDetailLoader id={id} user={user} />}
    </Drawer>
  );
}
