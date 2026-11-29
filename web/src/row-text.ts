import { useSyncExternalStore } from "react";

// A later preference control calls setRowTextMode. "colored" follows the card.
// "plain" keeps the ordinary light and dark text. The choice is stored like the theme.
export const rowTextStorageKey = "boggled-row-text";
const change = "boggled-row-text-change";

export type RowTextMode = "colored" | "plain";
export type RowTone = "w" | "u" | "b" | "r" | "g" | "gold" | "colorless";

const mana = new Set(["W", "U", "B", "R", "G"]);

// The Color column is this array joined. Two or more mana colors are gold.
export function rowTone(colors: readonly string[]): RowTone {
  const present = new Set<string>();
  for (const color of colors) {
    const code = color.toUpperCase();
    if (mana.has(code)) present.add(code);
  }
  if (present.size > 1) return "gold";
  if (present.size === 1) return [...present][0].toLowerCase() as RowTone;
  return "colorless";
}

function applyRowText(value: string | null) {
  document.documentElement.dataset.rowText = value === "plain" ? "plain" : "colored";
  window.dispatchEvent(new Event(change));
}

function subscribe(listener: () => void) {
  window.addEventListener(change, listener);
  return () => window.removeEventListener(change, listener);
}

function currentMode(): RowTextMode {
  return document.documentElement.dataset.rowText === "plain" ? "plain" : "colored";
}

export function useRowTextMode(): RowTextMode {
  return useSyncExternalStore(subscribe, currentMode);
}

export function setRowTextMode(mode: RowTextMode) {
  applyRowText(mode);
  try {
    localStorage.setItem(rowTextStorageKey, mode);
  } catch {
    // The current window still supports both modes when storage is blocked.
  }
}

if (typeof document !== "undefined") {
  try {
    applyRowText(localStorage.getItem(rowTextStorageKey));
  } catch {
    applyRowText(null);
  }
  window.addEventListener("storage", (event) => {
    if (event.key === rowTextStorageKey || event.key === null) applyRowText(event.newValue);
  });
}
