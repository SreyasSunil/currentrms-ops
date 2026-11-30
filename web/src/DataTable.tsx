import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef, Pagination } from "./types";
import { SkeletonTable } from "./Skeleton";

type SortDir = "asc" | "desc" | null;
interface TableState {
  sig: string;
  order: string[];
  visible: Record<string, boolean>;
  sortKey: string | null;
  sortDir: SortDir;
}

export const PAGE_SIZE_OPTIONS = [25, 50, 100, 0] as const; // 0 = Full
export const apiPageSize = (size: number): number => size === 0 ? 100_000 : size;

/**
 * The single table component used everywhere in the app.
 *
 * Per table (identified by `tableId`) it persists column order, visibility
 * and sort. Headers sort; the Columns menu hides/reorders columns. A shared
 * Rows selector offers 25 / 50 / 100 / Full. Server-paginated tables receive
 * `pagination` + `onPage`; otherwise the table pages locally.
 */
export function DataTable<T extends { id?: number }>({
  tableId, columns, rows, pagination, onPage, empty,
  showPicker = true, loading = false, dense = false,
  pageSize = 0, onPageSize,
}: {
  tableId: string;
  columns: ColumnDef<T>[];
  rows: T[];
  pagination?: Pagination;
  onPage?: (p: number) => void;
  empty?: string;
  showPicker?: boolean;
  loading?: boolean;
  dense?: boolean;
  /** 0 means "Full" (no client-side slicing). */
  pageSize?: number;
  onPageSize?: (n: number) => void;
}) {
  const storageKey = `currentrms.table.${tableId}`;
  const signature = useMemo(() => columns.map((c) => `${c.key}:${c.optional ? 1 : 0}`).join("|"), [columns]);
  const defaults = useMemo<TableState>(() => ({
    sig: signature,
    order: columns.map((c) => c.key),
    visible: Object.fromEntries(columns.map((c) => [c.key, !c.optional])),
    sortKey: null,
    sortDir: null,
  }), [columns]);

  const [state, setState] = useState<TableState>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return defaults;
      const saved = JSON.parse(raw) as Partial<TableState>;
      if (saved.sig !== signature) return defaults;
      return {
        sig: signature,
        order: [...(saved.order ?? []).filter((k) => defaults.order.includes(k)),
          ...defaults.order.filter((k) => !(saved.order ?? []).includes(k))],
        visible: { ...defaults.visible, ...(saved.visible ?? {}) },
        sortKey: saved.sortKey && defaults.order.includes(saved.sortKey) ? saved.sortKey : null,
        sortDir: saved.sortDir ?? null,
      };
    } catch { return defaults; }
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [localPage, setLocalPage] = useState(1);

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage disabled */ }
  }, [state, storageKey]);

  const cycleSort = useCallback((key: string) => setState((s) => {
    if (s.sortKey !== key) return { ...s, sortKey: key, sortDir: "asc" };
    if (s.sortDir === "asc") return { ...s, sortDir: "desc" };
    return { ...s, sortKey: null, sortDir: null };
  }), []);

  const move = useCallback((key: string, direction: -1 | 1) => setState((s) => {
    const i = s.order.indexOf(key);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= s.order.length) return s;
    const order = [...s.order];
    [order[i], order[j]] = [order[j], order[i]];
    return { ...s, order };
  }), []);

  const sorted = useMemo(() => {
    if (!state.sortKey || !state.sortDir) return rows;
    const val = (row: T) => row[state.sortKey as keyof T];
    return [...rows].sort((a, b) => {
      const av = val(a), bv = val(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp = typeof av === "number" && typeof bv === "number"
        ? av - bv : String(av).localeCompare(String(bv));
      return state.sortDir === "asc" ? cmp : -cmp;
    });
  }, [rows, state.sortKey, state.sortDir]);

  const shown = state.order
    .map((key) => columns.find((c) => c.key === key))
    .filter((c): c is ColumnDef<T> => Boolean(c) && (
      c!.optional ? state.visible[c!.key] === true : state.visible[c!.key] !== false
    ));

  // Server pagination when provided; otherwise page locally using pageSize.
  const serverPage = pagination?.page ?? localPage;
  const serverPages = pagination?.pages ?? 1;
  const clientPages = pageSize > 0 ? Math.ceil(sorted.length / pageSize) : 1;
  const page = serverPage;
  const pages = pagination ? serverPages : clientPages;
  const visibleRows = pagination || pageSize === 0
    ? sorted
    : sorted.slice((localPage - 1) * pageSize, localPage * pageSize);

  function goTo(next: number) {
    if (pagination && onPage) onPage(next);
    else setLocalPage(next);
  }
  function changeSize(next: number) {
    setLocalPage(1);
    onPageSize?.(next);
  }

  return (
    <>
      <div className="table-toolbar">
        <span className="muted">{rows.length} shown{pagination ? ` of ${pagination.total}` : ""}</span>
        <div className="table-toolbar-actions">
          <label className="inline-select">Rows
            <select value={pageSize} onChange={(e) => changeSize(Number(e.target.value))}
              aria-label="Rows per page">
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>{n === 0 ? "Full" : n}</option>
              ))}
            </select>
          </label>
          {showPicker && (
            <div className="column-picker">
              <button className="btn small" onClick={() => setPickerOpen((v) => !v)}
                aria-expanded={pickerOpen}>▦ Columns</button>
              {pickerOpen && (
                <div className="picker-menu">
                  <div className="picker-head">
                    <strong>Columns</strong>
                    <button className="btn small" onClick={() => setState(defaults)}>Reset</button>
                  </div>
                  <p className="picker-hint">Use ↑ ↓ to reorder columns.</p>
                  {state.order.map((key) => {
                    const col = columns.find((c) => c.key === key);
                    if (!col) return null;
                    return (
                      <div className="picker-row" key={key}>
                        <input id={`col-${tableId}-${key}`} type="checkbox"
                          checked={col.optional ? state.visible[key] === true : state.visible[key] !== false}
                          onChange={(e) => setState((s) => ({
                            ...s, visible: { ...s.visible, [key]: e.target.checked },
                          }))} />
                        <label htmlFor={`col-${tableId}-${key}`}>{col.label}</label>
                        <button className="btn tiny" aria-label={`Move ${col.label} left`}
                          onClick={() => move(key, -1)}>↑</button>
                        <button className="btn tiny" aria-label={`Move ${col.label} right`}
                          onClick={() => move(key, 1)}>↓</button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {loading ? (
        <SkeletonTable rows={Math.min(8, pageSize || 6)} columns={shown.length || 5} />
      ) : sorted.length === 0 ? (
        <div className="empty"><div className="empty-icon">◌</div><p>{empty ?? "No records to display."}</p></div>
      ) : (
        <div className="table-wrap">
          <table className={dense ? "dense" : undefined}>
            <thead><tr>
              {shown.map((c) => (
                <th key={c.key} scope="col">
                  <button className="sort-head" type="button" onClick={() => cycleSort(c.key)}
                    aria-label={`Sort by ${c.label}`}>
                    {c.label}
                    <span className="sort-icon">
                      {state.sortKey === c.key ? (state.sortDir === "asc" ? "▲" : "▼") : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr></thead>
            <tbody>
              {visibleRows.map((row, i) => (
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
      {pages > 1 && (
        <div className="pager">
          <button className="btn small" disabled={page <= 1} onClick={() => goTo(page - 1)}>‹ Prev</button>
          <span>Page {page} of {pages}</span>
          <button className="btn small" disabled={page >= pages} onClick={() => goTo(page + 1)}>Next ›</button>
        </div>
      )}
    </>
  );
}
