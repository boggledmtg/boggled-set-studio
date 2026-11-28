import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { CardListEntry } from "./api";
import {
  cardColumns, cellText, matchingCards, minimumColumnWidth, nameColumn, pickerColumns, visibleColumns,
  type CardColumn, type Grid, type GridChange,
} from "./card-columns";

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

export function CardList({ cards, selected, grid, change, choose }: {
  cards: CardListEntry[]; selected?: string | null; grid: Grid;
  change: (edit: GridChange) => void; choose: (id: string) => void;
}) {
  const catalogue = useMemo(() => cardColumns(cards), [cards]);
  const columns = useMemo(() => visibleColumns(catalogue, grid), [catalogue, grid]);
  const rows = useMemo(() => matchingCards(cards, columns, grid), [cards, columns, grid]);
  const [picker, setPicker] = useState<CardColumn[] | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const drag = useRef<{ from: number; moved: boolean; target: string | null } | null>(null);
  const resize = useRef<{ from: number; width: number } | null>(null);
  const skipSort = useRef(false);

  function openPicker() {
    setPicker(pickerColumns(catalogue, columns));
  }

  function columnAt(event: PointerEvent<HTMLButtonElement>) {
    return document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("th[data-column]")
      ?.dataset.column ?? null;
  }

  function dragHeader(event: PointerEvent<HTMLButtonElement>, id: string) {
    const current = drag.current;
    if (!current || (!current.moved && Math.abs(event.clientX - current.from) < 5)) return;
    current.moved = true;
    const container = scroller.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      if (event.clientX > rect.right - 28) container.scrollLeft += 18;
      if (event.clientX < rect.left + 28) container.scrollLeft -= 18;
    }
    const target = columnAt(event);
    current.target = target === id ? null : target;
    setDropTarget(current.target);
  }

  function finishDrag(id: string, commit: boolean) {
    const current = drag.current;
    drag.current = null;
    setDropTarget(null);
    if (!current?.moved) return;
    skipSort.current = true;
    if (commit && current.target) change({ kind: "reorder", id, target: current.target });
  }

  const columnWidth = (column: CardColumn) => grid.widths[column.id] ?? column.width;
  const widths = columns.map((column) => resizing?.id === column.id ? resizing.width : columnWidth(column));

  return <>
    <div className="card-list-tools"><button type="button" onClick={openPicker}>Columns…</button></div>
    <div className="card-list-scroll" ref={scroller}>
      {columns.length === 0 ? <p className="empty-note">No columns visible</p> :
        <table style={{ width: widths.reduce((total, width) => total + width, 0) }}>
          <colgroup>{columns.map(({ id }, index) => <col key={id} style={{ width: widths[index] }} />)}</colgroup>
          <thead onContextMenu={(event) => {
            if (event.target instanceof HTMLInputElement) return;
            event.preventDefault();
            openPicker();
          }}>
            <tr>{columns.map((column, index) => {
              const { id, label, path } = column;
              const direction = grid.sort?.id === id ? grid.sort.direction : undefined;
              return <th scope="col" key={id} data-column={id} aria-sort={direction}
                className={id === dropTarget ? "column-drop-target" : undefined}>
                <button type="button" className="column-sort" aria-label={`Sort by ${label}`} title={path}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    skipSort.current = false;
                    drag.current = { from: event.clientX, moved: false, target: null };
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={(event) => dragHeader(event, id)}
                  onPointerUp={() => finishDrag(id, true)}
                  onLostPointerCapture={() => { if (drag.current) finishDrag(id, false); }}
                  onClick={(event) => {
                    if (!skipSort.current || event.detail === 0) change({ kind: "sort", id });
                    skipSort.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                    const target = columns[index + (event.key === "ArrowLeft" ? -1 : 1)];
                    if (target) {
                      event.preventDefault();
                      change({ kind: "reorder", id, target: target.id });
                    }
                  }}>
                  <span>{label}</span>
                  {direction && <span aria-hidden="true">{direction === "ascending" ? "▲" : "▼"}</span>}
                </button>
                <input type="text" aria-label={`Filter ${label}`} placeholder="Filter"
                  value={grid.filters[id] ?? ""} onChange={(event) => change({ kind: "filter", id, value: event.target.value })} />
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
          <tbody>{rows.map((card) => <tr key={card.uuid} aria-selected={card.uuid === selected}
            tabIndex={0} onClick={() => choose(card.uuid)} onKeyDown={(event) => {
              if (event.key === "Enter") choose(card.uuid);
            }}>
            {columns.map((column) => {
              const text = cellText(column.value(card));
              return <td key={column.id} title={text}>{text}
                {column.id === nameColumn && card.otherFaceIds?.length > 0 &&
                  <span className="face-side"> ({card.side.toUpperCase()})</span>}
              </td>;
            })}
          </tr>)}</tbody>
        </table>}
      {columns.length > 0 && !rows.length && <p className="empty-note">{cards.length ? "No matching cards" : "No cards"}</p>}
    </div>
    {picker && <ColumnPicker columns={picker} visible={grid.visible} close={() => setPicker(null)} apply={(ids) => {
      change({ kind: "visible", ids });
      setPicker(null);
    }} />}
  </>;
}
