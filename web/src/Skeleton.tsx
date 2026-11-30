/**
 * Loading states that mirror the shape of the real content so the layout
 * never jumps. All skeletons are decorative and announce one polite status.
 */
import type { ReactNode } from "react";

export function Skeleton({
  width, height, radius = 6, className = "", circle = false,
}: {
  width?: string | number;
  height?: string | number;
  radius?: number;
  className?: string;
  circle?: boolean;
}) {
  return (
    <span
      className={`skeleton ${className}`}
      style={{
        width,
        height,
        borderRadius: circle ? "50%" : radius,
      }}
      aria-hidden="true"
    />
  );
}

function Loading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="skeleton-root" role="status" aria-label={label} aria-busy="true">
      {children}
    </div>
  );
}

export function SkeletonText({ lines = 3, widths }: { lines?: number; widths?: string[] }) {
  return (
    <span className="skeleton-lines" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} height={11} width={widths?.[i] ?? (i === lines - 1 ? "62%" : "100%")} />
      ))}
    </span>
  );
}

export function SkeletonMetrics({ count = 5 }: { count?: number }) {
  return (
    <Loading label="Loading metrics">
      <div className="metrics">
        {Array.from({ length: count }, (_, i) => (
          <div className="metric" key={i}>
            <Skeleton width="58%" height={10} />
            <Skeleton width="40%" height={26} radius={8} />
          </div>
        ))}
      </div>
    </Loading>
  );
}

/** Bar-chart placeholder with axis lines, matching the Recharts layout. */
export function SkeletonChart({ height = 240, bars = 8 }: { height?: number; bars?: number }) {
  const heights = [55, 78, 42, 90, 63, 48, 72, 35, 66, 52];
  return (
    <Loading label="Loading chart">
      <div className="skeleton-chart" style={{ height }} aria-hidden="true">
        <span className="chart-axis" />
        {Array.from({ length: bars }, (_, i) => (
          <Skeleton key={i} height={`${heights[i % heights.length]}%`} width="6%" radius={4} />
        ))}
      </div>
    </Loading>
  );
}

/** Donut + legend placeholder for the country widget. */
export function SkeletonDonut({ height = 240, rows = 5 }: { height?: number; rows?: number }) {
  return (
    <Loading label="Loading country chart">
      <div className="skeleton-donut" style={{ minHeight: height }} aria-hidden="true">
        <div className="skeleton-donut-ring">
          <Skeleton width={90} height={11} />
          <Skeleton width={54} height={9} />
        </div>
        <ul className="skeleton-donut-list">
          {Array.from({ length: rows }, (_, i) => (
            <li key={i}>
              <Skeleton width={9} height={9} circle />
              <Skeleton width={`${55 + (i % 3) * 12}%`} height={10} />
              <Skeleton width={34} height={10} />
            </li>
          ))}
        </ul>
      </div>
    </Loading>
  );
}

/** Toolbar skeleton for filter bars, date ranges, toggles and selects. */
export function SkeletonControls({ fields = 4 }: { fields?: number }) {
  return (
    <Loading label="Loading filters">
      <div className="skeleton-controls" aria-hidden="true">
        <div className="skeleton-presets">
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} width={62 + i * 8} height={20} radius={999} />)}
        </div>
        <div className="skeleton-fields">
          {Array.from({ length: fields }, (_, i) => (
            <div key={i}><Skeleton width={80 + (i % 3) * 20} height={9} /><Skeleton width={130} height={30} radius={6} /></div>
          ))}
        </div>
      </div>
    </Loading>
  );
}

export function SkeletonTable({ rows = 6, columns = 6 }: { rows?: number; columns?: number }) {
  const widths = ["82%", "94%", "64%", "78%", "58%", "70%", "52%", "88%"];
  return (
    <Loading label="Loading table rows">
      <div className="skeleton-table" aria-hidden="true">
        <div className="skeleton-thead">
          {Array.from({ length: columns }, (_, i) => (
            <Skeleton key={i} width="70%" height={9} />
          ))}
        </div>
        {Array.from({ length: rows }, (_, r) => (
          <div className="skeleton-tr" key={r}>
            {Array.from({ length: columns }, (_, c) => (
              <Skeleton key={c} width={widths[(r + c) % widths.length]} height={11} />
            ))}
          </div>
        ))}
      </div>
    </Loading>
  );
}

export function SkeletonCard({
  title, children, height,
}: { title?: string; children?: ReactNode; height?: number }) {
  return (
    <section className="card" aria-busy="true">
      {title && <div className="card-head"><h2>{title}</h2></div>}
      <div className="card-body" style={{ minHeight: height }}>
        {children ?? <SkeletonText lines={4} />}
      </div>
    </section>
  );
}

/** Result rows / notification cards / user rows. */
export function SkeletonList({ rows = 4 }: { rows?: number }) {
  return (
    <Loading label="Loading list">
      <div className="skeleton-list" aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <div className="skeleton-list-row" key={i}>
            <Skeleton width={28} height={28} radius={8} />
            <div className="skeleton-list-text">
              <Skeleton width={`${44 + (i % 3) * 12}%`} height={12} />
              <Skeleton width={`${68 + (i % 2) * 10}%`} height={10} />
            </div>
            <Skeleton width={54} height={22} radius={6} />
          </div>
        ))}
      </div>
    </Loading>
  );
}

/** Drawer body placeholder: header controls + table rows. */
export function SkeletonDrawer({ rows = 6 }: { rows?: number }) {
  return (
    <Loading label="Loading panel">
      <div className="skeleton-drawer" aria-hidden="true">
        <SkeletonControls fields={3} />
        <div style={{ marginTop: 16 }}>
          <SkeletonTable rows={rows} columns={5} />
        </div>
      </div>
    </Loading>
  );
}

export function Spinner({ label, small = false }: { label?: string; small?: boolean }) {
  return (
    <span className={`spinner-wrap ${small ? "small" : ""}`} role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      {label && <span>{label}</span>}
    </span>
  );
}

export function LoadingPanel({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="loading-panel">
      <Spinner label={label} />
    </div>
  );
}

/** Small inline indicator for buttons that are doing work. */
export function Busy({ busy, children, busyLabel }: {
  busy: boolean; children: ReactNode; busyLabel?: string;
}) {
  return busy ? <><Spinner small /> {busyLabel ?? "Working…"}</> : <>{children}</>;
}
