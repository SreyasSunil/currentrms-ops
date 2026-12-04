import { useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef, Pagination } from "./types";
import { dateTime } from "./types";
import { toast } from "./experience/Toast";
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
 * Column order/visibility/sort are persisted per `tableId`. Sorting is either
 * controlled (`onSort` → server sorts the FULL dataset before pagination) or
 * local (used for already-complete small datasets). Rows are selectable with
 * a header select-all for the currently visible page.
 */
export function DataTable<T extends { id?: number }>({
  tableId, columns, rows, pagination, onPage, empty,
  showPicker = true, loading = false, dense = false,
  pageSize = 0, onPageSize,
  sortKey: controlledSortKey, sortDir: controlledSortDir, onSort,
  selectable = true, onSelectionChange,
  onRowClick, exportName, fetchAllForExport,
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
  pageSize?: number;
  onPageSize?: (n: number) => void;
  /** Controlled sort: parent sends sort/order to the API and sorts ALL rows. */
  sortKey?: string | null;
  sortDir?: SortDir;
  onSort?: (key: string | null, dir: SortDir) => void;
  selectable?: boolean;
  onSelectionChange?: (ids: number[]) => void;
  /** Makes rows clickable (and keyboard-activatable), e.g. to open a detail drawer. */
  onRowClick?: (row: T) => void;
  /** Shows an Export CSV button; the value is the file name stem. */
  exportName?: string;
  /** For server-paginated tables: every row matching the current filters. */
  fetchAllForExport?: () => Promise<T[]>;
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
  const [selected, setSelected] = useState<Set<number>>(new Set());

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage disabled */ }
  }, [state, storageKey]);

  const activeSortKey = onSort ? (controlledSortKey ?? null) : state.sortKey;
  const activeSortDir = onSort ? (controlledSortDir ?? null) : state.sortDir;

  const cycleSort = useCallback((key: string) => {
    if (onSort) {
      if (activeSortKey !== key) { onSort(key, "asc"); return; }
      if (activeSortDir === "asc") { onSort(key, "desc"); return; }
      onSort(null, null);
      return;
    }
    setState((s) => {
      if (s.sortKey !== key) return { ...s, sortKey: key, sortDir: "asc" };
      if (s.sortDir === "asc") return { ...s, sortDir: "desc" };
      return { ...s, sortKey: null, sortDir: null };
    });
  }, [onSort, activeSortKey, activeSortDir]);

  const move = useCallback((key: string, direction: -1 | 1) => setState((s) => {
    const i = s.order.indexOf(key);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= s.order.length) return s;
    const order = [...s.order];
    [order[i], order[j]] = [order[j], order[i]];
    return { ...s, order };
  }), []);

  const sorted = useMemo(() => {
    // When the parent controls sorting, the API has already sorted every row.
    if (onSort || !activeSortKey || !activeSortDir) return rows;
    const val = (row: T) => row[activeSortKey as keyof T];
    return [...rows].sort((a, b) => {
      const av = val(a), bv = val(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp = typeof av === "number" && typeof bv === "number"
        ? av - bv : String(av).localeCompare(String(bv));
      return activeSortDir === "asc" ? cmp : -cmp;
    });
  }, [rows, onSort, activeSortKey, activeSortDir]);

  const shown = state.order
    .map((key) => columns.find((c) => c.key === key))
    .filter((c): c is ColumnDef<T> => Boolean(c) && (
      c!.optional ? state.visible[c!.key] === true : state.visible[c!.key] !== false
    ));

  const serverPages = pagination?.pages ?? 1;
  const clientPages = pageSize > 0 ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  // Client paging: never sit on a page that no longer exists (fewer rows after
  // a refresh, a filter or a different tab), which showed an empty table.
  const clientPage = Math.min(localPage, clientPages);
  const page = pagination?.page ?? clientPage;
  const pages = pagination ? serverPages : clientPages;
  const visibleRows = pagination || pageSize === 0
    ? sorted
    : sorted.slice((clientPage - 1) * pageSize, clientPage * pageSize);
  // A different table in the same slot (e.g. Sync logs Runs ↔ API errors) starts at page 1.
  useEffect(() => { setLocalPage(1); }, [tableId]);

  const rowIds = visibleRows.map((r) => r.id).filter((id): id is number => id != null);
  const allSelected = rowIds.length > 0 && rowIds.every((id) => selected.has(id));
  const someSelected = rowIds.some((id) => selected.has(id));

  function toggleAll() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) rowIds.forEach((id) => next.delete(id));
      else rowIds.forEach((id) => next.add(id));
      onSelectionChange?.([...next]);
      return next;
    });
  }
  function toggleOne(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      onSelectionChange?.([...next]);
      return next;
    });
  }
  function clearSelection() {
    setSelected(new Set());
    onSelectionChange?.([]);
  }

  function goTo(next: number) {
    if (pagination && onPage) onPage(next);
    else setLocalPage(next);
  }
  const [exporting, setExporting] = useState(false);
  async function exportCsv() {
    setExporting(true);
    try {
      const all = fetchAllForExport ? await fetchAllForExport() : sorted;
      const file = `${exportName ?? tableId}-${new Date().toISOString().slice(0, 10)}.csv`;
      downloadCsv(file, shown, all);
      toast(`Exported ${all.length.toLocaleString()} row${all.length === 1 ? "" : "s"}`, { detail: file });
    } catch (e) {
      toast("Export failed", { tone: "error", detail: e instanceof Error ? e.message : String(e) });
    } finally { setExporting(false); }
  }

  function changeSize(next: number) {
    setLocalPage(1);
    onPageSize?.(next);
  }

  return (
    <>
      <div className="table-toolbar">
        <span className="muted">
          {/* Client-paged tables hold every row, so count what's on screen. */}
          {visibleRows.length} shown
          {pagination ? ` of ${pagination.total}` : visibleRows.length < sorted.length ? ` of ${sorted.length}` : ""}
          {selected.size > 0 && <> · <strong>{selected.size} selected</strong></>}
        </span>
        <div className="table-toolbar-actions">
          {selected.size > 0 && (
            <button className="btn small" onClick={clearSelection}>Clear selection</button>
          )}
          {exportName && (
            <button className="btn small" onClick={exportCsv} disabled={exporting || loading}
              title="Download the visible columns for all rows matching the current filters">
              {exporting ? "Exporting…" : "⇩ Export CSV"}
            </button>
          )}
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
        <SkeletonTable rows={Math.min(8, pageSize || 6)} columns={shown.length + (selectable ? 1 : 0)} />
      ) : sorted.length === 0 ? (
        <div className="empty"><div className="empty-icon">◌</div><p>{empty ?? "No records to display."}</p></div>
      ) : (
        <div className="table-wrap">
          <table className={dense ? "dense" : undefined}>
            <thead><tr>
              {selectable && (
                <th scope="col" className="select-cell">
                  <input type="checkbox" aria-label="Select all rows on this page"
                    checked={allSelected} ref={(el) => { if (el) el.indeterminate = someSelected && !allSelected; }}
                    onChange={toggleAll} disabled={rowIds.length === 0} />
                </th>
              )}
              {shown.map((c) => (
                <th key={c.key} scope="col"
                  aria-sort={activeSortKey === c.key && activeSortDir ? (activeSortDir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.sortable === false ? <span className="sort-head static">{c.label}</span> : (
                    <button className="sort-head" type="button" onClick={() => cycleSort(c.key)}
                      aria-label={`Sort by ${c.label}`}>
                      {c.label}
                      <span className="sort-icon">
                        {activeSortKey === c.key && activeSortDir
                          ? (activeSortDir === "asc" ? "▲" : "▼") : "↕"}
                      </span>
                    </button>
                  )}
                </th>
              ))}
            </tr></thead>
            <tbody>
              {visibleRows.map((row, i) => (
                <tr key={row.id ?? i}
                  className={[row.id != null && selected.has(row.id) ? "selected" : "", onRowClick ? "clickable" : ""]
                    .filter(Boolean).join(" ") || undefined}
                  {...(onRowClick ? {
                    tabIndex: 0,
                    onClick: (e: React.MouseEvent) => {
                      // Checkboxes, links and buttons inside the row keep their own behaviour.
                      if ((e.target as HTMLElement).closest("input, a, button, label")) return;
                      onRowClick(row);
                    },
                    onKeyDown: (e: React.KeyboardEvent) => {
                      if (e.key === "Enter" && e.target === e.currentTarget) onRowClick(row);
                    },
                  } : {})}>
                  {selectable && (
                    <td className="select-cell">
                      <input type="checkbox" aria-label={`Select row ${row.id ?? i}`}
                        checked={row.id != null && selected.has(row.id)}
                        onChange={() => row.id != null && toggleOne(row.id)} />
                    </td>
                  )}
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

/** Excel-friendly CSV: BOM for UTF-8 (Arabic names), CRLF, quoted cells, formula-injection guard. */
function downloadCsv<T>(fileName: string, columns: ColumnDef<T>[], rows: T[]): void {
  const cell = (v: unknown): string => {
    if (v == null) return "";
    let text = String(v);
    // A leading = + - @ makes spreadsheets evaluate the cell as a formula.
    if (/^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text))) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const valueOf = (c: ColumnDef<T>, row: T): unknown => {
    if (c.exportValue) return c.exportValue(row);
    const raw = (row as Record<string, unknown>)[c.key];
    return typeof raw === "string" && /_at$/.test(c.key) ? dateTime(raw) : raw;
  };
  const lines = [columns.map((c) => cell(c.label)).join(",")];
  for (const row of rows) lines.push(columns.map((c) => cell(valueOf(c, row))).join(","));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.parentNode?.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
