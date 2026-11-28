/**
 * Loading states that keep the layout stable while data arrives.
 * Skeletons mirror the shape of the real content, so the page never jumps.
 */
import type { ReactNode } from "react";

export function Skeleton({
  width, height, radius = 6, className = "",
}: { width?: string | number; height?: string | number; radius?: number; className?: string }) {
  return (
    <span
      className={`skeleton ${className}`}
      style={{ width, height, borderRadius: radius }}
      aria-hidden="true"
    />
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
    <div className="metrics" aria-label="Loading metrics">
      {Array.from({ length: count }, (_, i) => (
        <div className="metric" key={i}>
          <Skeleton width="58%" height={10} />
          <Skeleton width="40%" height={26} radius={8} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonChart({ height = 240 }: { height?: number }) {
  const bars = [55, 78, 42, 90, 63, 48, 72, 35];
  return (
    <div className="skeleton-chart" style={{ height }} aria-hidden="true">
      {bars.map((h, i) => <Skeleton key={i} height={`${h}%`} width="7%" radius={4} />)}
    </div>
  );
}

export function SkeletonTable({ rows = 6, columns = 6 }: { rows?: number; columns?: number }) {
  return (
    <div className="skeleton-table" aria-label="Loading rows">
      <div className="skeleton-thead">
        {Array.from({ length: columns }, (_, i) => <Skeleton key={i} width="70%" height={9} />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div className="skeleton-tr" key={r}>
          {Array.from({ length: columns }, (_, c) => (
            <Skeleton key={c} width={c === 0 ? "80%" : `${60 + ((r + c) % 4) * 10}%`} height={11} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonCard({
  title, children, height,
}: { title?: string; children?: ReactNode; height?: number }) {
  return (
    <section className="card">
      {title && <div className="card-head"><h2>{title}</h2></div>}
      <div className="card-body" style={{ minHeight: height }}>
        {children ?? <SkeletonText lines={4} />}
      </div>
    </section>
  );
}

export function SkeletonList({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-list-row" key={i}>
          <Skeleton width={28} height={28} radius={8} />
          <div className="skeleton-list-text"><Skeleton width="48%" height={12} /><Skeleton width="72%" height={10} /></div>
          <Skeleton width={54} height={22} radius={6} />
        </div>
      ))}
    </div>
  );
}

export function Spinner({ label, small = false }: { label?: string; small?: boolean }) {
  return (
    <span className={`spinner-wrap ${small ? "small" : ""}`} role="status">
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
