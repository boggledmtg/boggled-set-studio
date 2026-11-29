import type { CardSummary } from "./api";

export function cardSelectionCounts(cards: readonly CardSummary[], selection: readonly string[]) {
  const selectedIds = new Set(selection);
  const all = new Set<string>();
  const selected = new Set<string>();
  for (const { uuid, otherFaceIds } of cards) {
    // Reciprocal face links give every face of the card the same lowest UUID.
    const card = otherFaceIds?.reduce((first, id) => id < first ? id : first, uuid) ?? uuid;
    all.add(card);
    if (selectedIds.has(uuid)) selected.add(card);
  }
  return { total: all.size, selected: selected.size };
}

export type RowModifiers = { shift: boolean; toggle: boolean };

export type RowSelection = {
  ids: string[];
  anchor: string | null;
  active: string | null;
};

// `rows` is the visible order. `anchor` is the last row clicked without Shift,
// and it can sit outside the selection after a toggle. `active` is the card
// shown in the detail panes.
export function nextRowSelection(
  rows: readonly string[],
  selected: readonly string[],
  anchor: string | null,
  active: string | null,
  clicked: string,
  modifiers: RowModifiers,
): RowSelection {
  if (!rows.includes(clicked)) return { ids: [...selected], anchor, active };

  if (!modifiers.shift) {
    if (!modifiers.toggle) return { ids: [clicked], anchor: clicked, active: clicked };
    const chosen = new Set(selected);
    if (chosen.has(clicked)) chosen.delete(clicked);
    else chosen.add(clicked);
    return {
      ids: orderedIds(rows, chosen, selected),
      anchor: clicked,
      active: chosen.has(clicked) ? clicked : stillActive(rows, chosen, selected, active, rows.indexOf(clicked)),
    };
  }

  const visibleAnchor = anchor && rows.includes(anchor) ? anchor : null;
  const origin = visibleAnchor ?? (active && rows.includes(active) ? active : clicked);
  const start = rows.indexOf(origin);
  const end = rows.indexOf(clicked);
  const range = rows.slice(Math.min(start, end), Math.max(start, end) + 1);
  const chosen = new Set(modifiers.toggle ? selected : []);
  for (const id of range) chosen.add(id);
  return {
    ids: orderedIds(rows, chosen, modifiers.toggle ? selected : []),
    anchor: visibleAnchor ?? origin,
    active: clicked,
  };
}

function orderedIds(rows: readonly string[], chosen: ReadonlySet<string>, previous: readonly string[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of [...rows, ...previous]) {
    if (!chosen.has(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function stillActive(
  rows: readonly string[],
  chosen: ReadonlySet<string>,
  previous: readonly string[],
  active: string | null,
  index: number,
): string | null {
  if (active && chosen.has(active)) return active;
  for (let distance = 1; distance < rows.length; distance += 1) {
    const after = rows[index + distance];
    if (after && chosen.has(after)) return after;
    const before = rows[index - distance];
    if (before && chosen.has(before)) return before;
  }
  return previous.find((id) => chosen.has(id)) ?? null;
}
