import { useEffect, useMemo, useState } from "react";
import type { ColumnDef, Pagination } from "./types";
import { SkeletonTable } from "./Skeleton";

type SortDir = "asc" | "desc" | null;

/**
 * Table with per-user column visibility and click-to-sort headers.
 * Column choices are stored in localStorage per table, so each person keeps
 * their own view. Clicking a header cycles ascending → descending → unsorted.
 */
export function DataTable<T extends { id?: number }>({
  tableId, columns, rows, pagination, onPage, empty, showPicker = true, loading = false,
}: {
  tableId: string;
  columns: ColumnDef<T>[];
  rows: T[];
  pagination?: Pagination;
  onPage?: (p: number) => void;
  empty?: string;
  showPicker?: boolean;
  loading?: boolean;
}) {
  const storageKey = `currentrms.columns.${tableId}`;
  const defaults = useMemo(() => {
    const initial: Record<string, boolean> = {};
    for (const c of columns) initial[c.key] = !c.optional;
    return initial;
  }, [columns]);

  const [visible, setVisible] = useState<Record<string, boolean>>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    } catch { return defaults; }
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>(null);

  useEffect(() => {
    setVisible((v) => {
      const next = { ...defaults };
      for (const key of Object.keys(v)) if (key in defaults) next[key] = v[key];
      return next;
    });
  }, [defaults]);
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(visible));
  }, [visible, storageKey]);

  function cycleSort(key: string) {
    if (sortKey !== key) { setSortKey(key); setSortDir("asc"); return; }
    if (sortDir === "asc") { setSortDir("desc"); return; }
    setSortKey(null); setSortDir(null);
  }

  const sorted = useMemo(() => {
    if (!sortKey || !sortDir) return rows;
    const val = (row: T) => row[sortKey as keyof T];
    return [...rows].sort((a, b) => {
      const av = val(a), bv = val(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp = typeof av === "number" && typeof bv === "number"
        ? av - bv
        : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
  }, [rows, sortKey, sortDir]);

  const shown = columns.filter((c) => visible[c.key] !== false);

  return (
    <>
      <div className="table-toolbar">
        <span className="muted">{rows.length} shown{pagination ? ` of ${pagination.total}` : ""}</span>
        {showPicker && (
          <div className="column-picker">
            <button className="btn small" onClick={() => setPickerOpen((v) => !v)}>▦ Columns</button>
            {pickerOpen && (
              <div className="picker-menu">
                <div className="picker-head">
                  <strong>Visible columns</strong>
                  <button className="btn small" onClick={() => setVisible(defaults)}>Reset</button>
                </div>
                {columns.map((c) => (
                  <label key={c.key}>
                    <input type="checkbox" checked={visible[c.key] !== false}
                      onChange={(e) => setVisible((v) => ({ ...v, [c.key]: e.target.checked }))} />
                    {c.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {loading ? (
        <SkeletonTable rows={Math.min(8, pagination?.pageSize ?? 6)} columns={shown.length} />
      ) : sorted.length === 0 ? (
        <div className="empty"><div className="empty-icon">◌</div><p>{empty ?? "No records to display."}</p></div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>
              {shown.map((c) => (
                <th key={c.key}>
                  <button className="sort-head" type="button" onClick={() => cycleSort(c.key)}
                    title="Sort ascending / descending">
                    {c.label}
                    <span className="sort-icon">
                      {sortKey === c.key ? (sortDir === "asc" ? "▲" : "▼") : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr></thead>
            <tbody>
              {sorted.map((row, i) => (
                <tr key={row.id ?? i}>
                  {shown.map((c) => (
                    <td key={c.key}>
                      {c.render ? c.render(row) : (row[c.key as keyof T] == null || row[c.key as keyof T] === ""
                        ? "—" : String(row[c.key as keyof T]))}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pagination && pagination.pages > 1 && onPage && (
        <div className="pager">
          <button className="btn small" disabled={pagination.page <= 1} onClick={() => onPage(pagination.page - 1)}>‹ Prev</button>
          <span>Page {pagination.page} of {pagination.pages}</span>
          <button className="btn small" disabled={pagination.page >= pagination.pages} onClick={() => onPage(pagination.page + 1)}>Next ›</button>
        </div>
      )}
    </>
  );
}
