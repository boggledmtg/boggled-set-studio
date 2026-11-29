import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import type { CardListEntry } from "./api";
import {
  cardColumns, cellText, columnAtTableX, columnDragShift, costColumn, matchingCards, minimumColumnWidth,
  nameColumn, pickerColumns, visibleColumns,
  type CardColumn, type Grid, type GridChange,
} from "./card-columns";
import { ManaCost } from "./mana-cost";
import { nextRowSelection, type RowModifiers } from "./row-selection";
import { rowTone } from "./row-text";

function HeaderIcon({ kind }: { kind: "filter" | "unsorted" | "ascending" | "descending" }) {
  const paths = {
    filter: "M2 3h12l-5 6v3l-2 1V9z",
    unsorted: "M3 4h10M3 8h10M3 12h10",
    ascending: "M8 13V3m-4 4 4-4 4 4",
    descending: "M8 3v10m-4-4 4 4 4-4",
  };
  return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[kind]} />
  </svg>;
}

function ColumnFilter({ id, label, anchor, value, change, close }: {
  id: string; label: string; anchor: HTMLButtonElement; value: string;
  change: (value: string) => void; close: () => void;
}) {
  const popup = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const panel = popup.current!;
    const scroller = anchor.closest(".card-list-scroll");
    function position() {
      const bounds = anchor.getBoundingClientRect();
      const clip = scroller?.getBoundingClientRect();
      if (!anchor.isConnected || (clip && (bounds.right <= clip.left || bounds.left >= clip.right))) {
        close();
        return;
      }
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8));
      const top = bounds.bottom + height + 12 > window.innerHeight
        ? Math.max(8, bounds.top - height - 4) : bounds.bottom + 4;
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    }
    function dismissOutside(event: Event) {
      if (event.target instanceof Node && !panel.contains(event.target) && !anchor.contains(event.target)) close();
    }
    position();
    input.current?.focus({ preventScroll: true });
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [anchor, close]);

  function finish() {
    anchor.focus({ preventScroll: true });
    close();
  }

  return createPortal(<form ref={popup} id={id} className="column-filter-popup" role="dialog"
    aria-label={`Filter ${label} column`} onSubmit={(event) => { event.preventDefault(); finish(); }}>
    <label>
      <span>Filter {label}</span>
      <input ref={input} type="text" value={value} onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish();
          }
          if ((event.ctrlKey || event.metaKey) && ["y", "z"].includes(event.key.toLowerCase())) event.stopPropagation();
        }} />
    </label>
  </form>, document.body);
}

function ColumnPicker({ columns, visible, apply, close }: {
  columns: CardColumn[]; visible: string[]; apply: (ids: string[]) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [checked, setChecked] = useState(() => new Set(visible));
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="column-picker" ref={dialog} aria-labelledby="column-picker-title"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <form onSubmit={(event) => {
      event.preventDefault();
      apply(columns.filter(({ id }) => checked.has(id)).map(({ id }) => id));
    }}>
      <h2 id="column-picker-title">Card list columns</h2>
      <div className="column-options">
        {columns.map(({ id, label, path, standard }) =>
          <label key={id} className={standard ? "default-column" : undefined} title={path}>
            <input type="checkbox" checked={checked.has(id)} onChange={(event) => {
              const selected = event.target.checked;
              setChecked((previous) => {
                const next = new Set(previous);
                if (selected) next.add(id);
                else next.delete(id);
                return next;
              });
            }} />
            <span>{label}</span>
          </label>,
        )}
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={close}>Cancel</button>
        <button type="submit">OK</button>
      </div>
    </form>
  </dialog>;
}

export function CardList({ cards, selected = null, selection, grid, change, choose, preload }: {
  cards: CardListEntry[]; selected?: string | null; selection?: readonly string[]; grid: Grid;
  change: (edit: GridChange) => void;
  choose: (next: { active: string | null; ids: string[] }) => void;
  preload: (id: string) => void;
}) {
  const catalogue = useMemo(() => cardColumns(cards), [cards]);
  const columns = useMemo(() => visibleColumns(catalogue, grid), [catalogue, grid]);
  const rows = useMemo(() => matchingCards(cards, columns, grid), [cards, columns, grid]);
  const chosen = selection ?? (selected ? [selected] : []);
  const anchor = useRef<string | null>(null);
  const ownedSelection = useRef<string[] | null>(null);
  const [picker, setPicker] = useState<CardColumn[] | null>(null);
  const [filterMenu, setFilterMenu] = useState<{ id: string; anchor: HTMLButtonElement } | null>(null);
  const filterPopupId = useId();
  const closeFilter = useCallback(() => setFilterMenu(null), []);
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const [activeColumn, setActiveColumn] = useState(nameColumn);
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const drag = useRef<{
    pointer: number; grab: number; moved: boolean; target: string | null;
    cells: Map<string, HTMLElement[]>;
  } | null>(null);
  const settle = useRef(0);
  const pendingReorder = useRef<(() => void) | null>(null);
  const resize = useRef<{ from: number; width: number } | null>(null);
  const hoverTimer = useRef(0);
  const typeAhead = useRef({ text: "", lastKey: 0 });
  const activeColumnId = columns.find(({ id }) => id === activeColumn)?.id ?? columns[0]?.id;
  const chosenIds = useMemo(() => new Set(chosen), [chosen]);
  const tabRow = rows.some((card) => card.uuid === selected) ? selected
    : rows.find((card) => chosenIds.has(card.uuid))?.uuid ?? rows[0]?.uuid;

  useEffect(() => {
    const ids = selection ?? (selected ? [selected] : []);
    const owned = ownedSelection.current;
    if (owned && owned.length === ids.length && owned.every((id, index) => id === ids[index])) return;
    anchor.current = selected ?? null;
    ownedSelection.current = [...ids];
  }, [selection, selected]);
  const filterColumn = columns.find(({ id }) => id === filterMenu?.id);

  useEffect(() => () => {
    window.clearTimeout(hoverTimer.current);
    window.clearTimeout(settle.current);
  }, []);

  function cancelPreload() {
    window.clearTimeout(hoverTimer.current);
  }

  function queuePreload(event: PointerEvent<HTMLTableRowElement>, card: CardListEntry) {
    if (event.pointerType !== "mouse") return;
    cancelPreload();
    if (!card.supported || card.uuid === selected || event.buttons) return;
    hoverTimer.current = window.setTimeout(() => preload(card.uuid), 140);
  }

  function openPicker() {
    cancelPreload();
    closeFilter();
    setPicker(pickerColumns(catalogue, columns));
  }

  function columnMetrics() {
    const headers = [...table.current?.querySelectorAll<HTMLElement>("thead th[data-column]") ?? []];
    return {
      ids: headers.map((header) => header.dataset.column ?? ""),
      widths: headers.map((header) => header.offsetWidth),
    };
  }

  function clearColumnMotion() {
    if (table.current?.tHead) table.current.tHead.style.zIndex = "";
    table.current?.querySelectorAll<HTMLElement>("[data-column]").forEach((cell) => {
      cell.style.transition = "";
      cell.style.transform = "";
      cell.style.zIndex = "";
      cell.style.position = "";
      cell.style.background = "";
      cell.style.boxShadow = "";
    });
  }

  function flushSettle() {
    window.clearTimeout(settle.current);
    settle.current = 0;
    const commit = pendingReorder.current;
    pendingReorder.current = null;
    clearColumnMotion();
    commit?.();
  }

  function placeColumns(
    cells: Map<string, HTMLElement[]>, dragged: string, target: string | null, dx: number, animateDragged: boolean,
  ) {
    const { ids, widths } = columnMetrics();
    const resting = columnDragShift(ids, widths, dragged, target);
    const planned: { cell: HTMLElement; moving: boolean; x: number; transition: string }[] = [];
    for (const id of ids) {
      const x = id === dragged && !animateDragged ? dx : resting[id] ?? 0;
      const moving = id === dragged;
      const transition = moving && !animateDragged ? "none" : "transform 180ms ease";
      for (const cell of cells.get(id) ?? []) planned.push({ cell, moving, x, transition });
    }
    // Arm the transition on an earlier frame than the release transform, or the dragged column jumps.
    let arm = false;
    for (const item of planned) {
      if (item.cell.style.transition !== item.transition) {
        item.cell.style.transition = item.transition;
        arm = true;
      }
    }
    if (arm && animateDragged) table.current?.getBoundingClientRect();
    for (const item of planned) {
      const next = item.x ? `translateX(${Math.round(item.x)}px)` : "";
      if (item.cell.style.transform !== next) item.cell.style.transform = next;
      const raised = item.cell.tagName === "TH";
      const z = item.moving ? (raised ? "4" : "2") : item.x ? (raised ? "2" : "1") : "";
      if (item.cell.style.zIndex !== z) item.cell.style.zIndex = z;
    }
  }

  function dragHeader(event: PointerEvent<HTMLButtonElement>, id: string) {
    const current = drag.current;
    if (!current || (!current.moved && Math.abs(event.clientX - current.pointer) < 5)) return;
    if (!current.moved) {
      if (table.current?.tHead) table.current.tHead.style.zIndex = "5";
      for (const group of current.cells.values()) {
        for (const cell of group) {
          const selected = cell.parentElement?.getAttribute("aria-selected") === "true";
          cell.style.position = "relative";
          cell.style.background = cell.tagName === "TH"
            ? "var(--chrome)" : selected ? "var(--selection)" : "var(--surface)";
          if (cell.tagName === "TH" && cell.dataset.column === id) {
            cell.style.boxShadow = "0 3px 10px var(--shadow)";
          }
        }
      }
    }
    current.moved = true;
    const container = scroller.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      if (event.clientX > rect.right - 28) container.scrollLeft += 18;
      if (event.clientX < rect.left + 28) container.scrollLeft -= 18;
    }
    const { ids, widths } = columnMetrics();
    const tableLeft = table.current?.getBoundingClientRect().left ?? 0;
    let layout = 0;
    for (let index = 0; index < ids.length; index += 1) {
      if (ids[index] === id) break;
      layout += widths[index];
    }
    const dx = event.clientX - tableLeft - layout - current.grab;
    current.target = columnAtTableX(ids, widths, event.clientX - tableLeft, id);
    placeColumns(current.cells, id, current.target, dx, false);
  }

  function finishDrag(id: string, commit: boolean) {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (!current.moved) {
      clearColumnMotion();
      return;
    }
    const target = commit ? current.target : null;
    placeColumns(current.cells, id, target, 0, true);
    pendingReorder.current = target ? () => change({ kind: "reorder", id, target }) : null;
    settle.current = window.setTimeout(flushSettle, 180);
  }

  function clearTypeAhead() {
    typeAhead.current.text = "";
  }

  function focusCell(row: number, column: number) {
    const cell = table.current?.tBodies.item(0)?.rows.item(row)?.cells.item(column);
    const container = scroller.current;
    if (!cell || !container) return;
    cell.focus({ preventScroll: true });
    const bounds = container.getBoundingClientRect();
    const target = cell.getBoundingClientRect();
    const top = table.current?.tHead?.getBoundingClientRect().bottom ?? bounds.top;
    const bottom = bounds.top + container.clientHeight;
    if (target.top < top) container.scrollTop += target.top - top;
    else if (target.bottom > bottom) container.scrollTop += target.bottom - bottom;
    const left = bounds.left + container.clientLeft;
    const right = left + container.clientWidth;
    if (target.left < left) container.scrollLeft += target.left - left;
    else if (target.right > right) container.scrollLeft += Math.min(target.left - left, target.right - right);
  }

  function selectCell(row: number, column: number, modifiers: RowModifiers) {
    const card = rows[row];
    const field = columns[column];
    if (!card || !field) return;
    cancelPreload();
    setActiveColumn(field.id);
    focusCell(row, column);
    const next = nextRowSelection(rows.map((item) => item.uuid), chosen, anchor.current, selected, card.uuid, modifiers);
    anchor.current = next.anchor;
    ownedSelection.current = next.ids;
    choose({ active: next.active, ids: next.ids });
  }

  function handleCellKey(event: KeyboardEvent<HTMLTableCellElement>, row: number, column: number) {
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
    if (event.nativeEvent.isComposing || metaKey || ((ctrlKey || altKey) && !event.getModifierState("AltGraph"))) return;
    switch (key) {
      case "ArrowUp":
      case "ArrowDown":
        event.preventDefault();
        clearTypeAhead();
        if (shiftKey && !anchor.current) anchor.current = rows[row]?.uuid ?? null;
        selectCell(row + (key === "ArrowUp" ? -1 : 1), column, { shift: shiftKey, toggle: false });
        return;
      case "ArrowLeft":
      case "ArrowRight": {
        event.preventDefault();
        clearTypeAhead();
        const next = column + (key === "ArrowLeft" ? -1 : 1);
        if (!columns[next]) return;
        setActiveColumn(columns[next].id);
        focusCell(row, next);
        return;
      }
      case "Enter":
        event.preventDefault();
        clearTypeAhead();
        selectCell(row, column, { shift: false, toggle: false });
        return;
      case "Escape":
        clearTypeAhead();
        return;
    }
    if (key !== "Backspace" && [...key].length !== 1) return;
    event.preventDefault();
    const now = performance.now();
    const previous = now - typeAhead.current.lastKey < 800 ? typeAhead.current.text : "";
    if (key === " " && !previous) {
      clearTypeAhead();
      selectCell(row, column, { shift: false, toggle: false });
      return;
    }
    const text = key === "Backspace" ? [...previous].slice(0, -1).join("") : previous + key;
    typeAhead.current = { text, lastKey: now };
    if (!text) return;
    const prefix = text.normalize().toLocaleLowerCase();
    const field = columns[column];
    const match = rows.findIndex((card) =>
      cellText(field.value(card)).trimStart().normalize().toLocaleLowerCase().startsWith(prefix));
    if (match >= 0) selectCell(match, column, { shift: false, toggle: false });
  }

  const columnWidth = (column: CardColumn) => grid.widths[column.id] ?? column.width;
  const widths = columns.map((column) => resizing?.id === column.id ? resizing.width : columnWidth(column));

  return <>
    <div className="card-list-scroll" ref={scroller} onScroll={cancelPreload}>
      {columns.length === 0 ? <p className="empty-note" onContextMenu={(event) => {
        event.preventDefault();
        openPicker();
      }}>No columns visible</p> :
        <table ref={table} style={{ width: widths.reduce((total, width) => total + width, 0) }}>
          <colgroup>{columns.map(({ id }, index) => <col key={id} style={{ width: widths[index] }} />)}</colgroup>
          <thead onContextMenu={(event) => {
            if (event.target instanceof HTMLInputElement) return;
            event.preventDefault();
            openPicker();
          }}>
            <tr>{columns.map((column, index) => {
              const { id, label } = column;
              const priority = grid.sorts.findIndex((sort) => sort.id === id);
              const direction = grid.sorts[priority]?.direction ?? "unsorted";
              const filterOpen = filterMenu?.id === id;
              const hasFilter = !!grid.filters[id]?.trim();
              const sortDescription = priority < 0 ? "Unsorted" : `${direction}, priority ${priority + 1}`;
              return <th scope="col" key={id} data-column={id} aria-sort={priority === 0 ? grid.sorts[0].direction : undefined}>
                <div className="column-heading">
                  <button type="button" className="column-label" aria-label={`Reorder ${label} column`}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      if (settle.current) {
                        flushSettle();
                        return;
                      }
                      const cells = new Map<string, HTMLElement[]>();
                      table.current?.querySelectorAll<HTMLElement>("[data-column]").forEach((cell) => {
                        const columnId = cell.dataset.column ?? "";
                        const list = cells.get(columnId);
                        if (list) list.push(cell);
                        else cells.set(columnId, [cell]);
                      });
                      const { ids, widths } = columnMetrics();
                      const tableLeft = table.current?.getBoundingClientRect().left ?? 0;
                      let layout = 0;
                      for (let position = 0; position < ids.length; position += 1) {
                        if (ids[position] === id) break;
                        layout += widths[position];
                      }
                      drag.current = {
                        pointer: event.clientX, grab: event.clientX - tableLeft - layout,
                        moved: false, target: null, cells,
                      };
                      event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => dragHeader(event, id)}
                    onPointerUp={() => finishDrag(id, true)}
                    onLostPointerCapture={() => { if (drag.current) finishDrag(id, false); }}
                    onKeyDown={(event) => {
                      if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                      const target = columns[index + (event.key === "ArrowLeft" ? -1 : 1)];
                      if (target) {
                        event.preventDefault();
                        change({ kind: "reorder", id, target: target.id });
                      }
                    }}>
                    {label}
                  </button>
                  <div className="column-actions">
                    <div className="column-control">
                      <button type="button" className="column-icon" aria-label={`Filter ${label}`} title={`Filter ${label}`}
                        aria-haspopup="dialog" aria-expanded={filterOpen} aria-controls={filterOpen ? filterPopupId : undefined}
                        onClick={(event) => {
                          setFilterMenu(filterOpen ? null : { id, anchor: event.currentTarget });
                        }}>
                        <HeaderIcon kind="filter" />
                      </button>
                      {hasFilter && <button type="button" className="column-badge column-clear"
                        aria-label={`Clear ${label} filter`} title={`Clear ${label} filter`}
                        onClick={(event) => {
                          const trigger = event.currentTarget.previousElementSibling;
                          if (trigger instanceof HTMLButtonElement) trigger.focus({ preventScroll: true });
                          change({ kind: "filter", id, value: "" });
                        }}>×</button>}
                    </div>
                    <div className="column-control">
                      <button type="button" className="column-icon" aria-label={`Sort by ${label}`}
                        aria-description={sortDescription} title={`Sort by ${label} · ${sortDescription}`}
                        onClick={() => change({ kind: "sort", id })}>
                        <HeaderIcon kind={direction} />
                        {priority >= 0 && <span className="column-badge" aria-hidden="true">{priority + 1}</span>}
                      </button>
                    </div>
                  </div>
                </div>
                <div role="separator" tabIndex={0} className="column-resize" aria-orientation="vertical"
                  aria-label={`Resize ${label}`} aria-valuemin={minimumColumnWidth} aria-valuenow={widths[index]}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    resize.current = { from: event.clientX, width: columnWidth(column) };
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    if (!resize.current) return;
                    setResizing({ id, width: Math.max(minimumColumnWidth, resize.current.width + event.clientX - resize.current.from) });
                  }}
                  onPointerUp={(event) => {
                    if (resize.current) change({ kind: "resize", id, width: resize.current.width + event.clientX - resize.current.from });
                  }}
                  onLostPointerCapture={() => { resize.current = null; setResizing(null); }}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    change({ kind: "resize", id, width: columnWidth(column) + (event.key === "ArrowLeft" ? -12 : 12) });
                  }} />
              </th>;
            })}</tr>
          </thead>
          <tbody onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) clearTypeAhead();
          }}>{rows.map((card, row) => <tr key={card.uuid} data-tone={rowTone(card.colors)}
            aria-selected={chosenIds.has(card.uuid)}
            onPointerEnter={(event) => queuePreload(event, card)} onPointerMove={(event) => queuePreload(event, card)}
            onPointerLeave={cancelPreload} onPointerCancel={cancelPreload}>
            {columns.map((column, index) => {
              const text = cellText(column.value(card));
              const cost = column.id === costColumn;
              return <td key={column.id} data-column={column.id}
                tabIndex={card.uuid === tabRow && column.id === activeColumnId ? 0 : -1}
                data-cost={cost ? "" : undefined}
                data-active-cell={card.uuid === selected && column.id === activeColumnId ? "" : undefined}
                onPointerDown={(event) => {
                  if (event.button === 0 && (event.shiftKey || event.ctrlKey || event.metaKey)) event.preventDefault();
                }}
                onClick={(event) => {
                  clearTypeAhead();
                  selectCell(row, index, { shift: event.shiftKey, toggle: event.ctrlKey || event.metaKey });
                }}
                onKeyDown={(event) => handleCellKey(event, row, index)}>
                {cost ? <ManaCost cost={text} /> : text}
                {column.id === nameColumn && card.otherFaceIds?.length > 0 &&
                  <span className="face-side"> ({card.side.toUpperCase()})</span>}
              </td>;
            })}
          </tr>)}</tbody>
        </table>}
      {columns.length > 0 && !rows.length && <p className="empty-note">{cards.length ? "No matching cards" : "No cards"}</p>}
    </div>
    {filterMenu && filterColumn && <ColumnFilter key={filterMenu.id} id={filterPopupId} label={filterColumn.label}
      anchor={filterMenu.anchor} value={grid.filters[filterMenu.id] ?? ""}
      change={(value) => change({ kind: "filter", id: filterMenu.id, value })} close={closeFilter} />}
    {picker && <ColumnPicker columns={picker} visible={grid.visible} close={() => setPicker(null)} apply={(ids) => {
      change({ kind: "visible", ids });
      setPicker(null);
    }} />}
  </>;
}
