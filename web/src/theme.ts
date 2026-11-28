import { useSyncExternalStore } from "react";

const key = "boggled-theme";
const change = "boggled-theme-change";

function applyTheme(value: string | null) {
  document.documentElement.dataset.theme = value === "dark" ? "dark" : "light";
  window.dispatchEvent(new Event(change));
}

try {
  applyTheme(localStorage.getItem(key));
} catch {
  applyTheme(null);
}

window.addEventListener("storage", (event) => {
  if (event.key === key || event.key === null) applyTheme(event.newValue);
});

function subscribe(listener: () => void) {
  window.addEventListener(change, listener);
  return () => window.removeEventListener(change, listener);
}

export function useTheme() {
  return useSyncExternalStore(subscribe, () => document.documentElement.dataset.theme === "dark" ? "dark" : "light");
}

export function setTheme(theme: "dark" | "light") {
  applyTheme(theme);
  try {
    localStorage.setItem(key, theme);
  } catch {
    // The current window still supports both modes when storage is blocked.
  }
}
