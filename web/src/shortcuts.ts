export function shortcutLabel(os: string, keys: string): string {
  return `${os === "macos" ? "Command" : "Ctrl"}+${keys}`;
}

export function shortcutAria(os: string, key: string): string {
  return `${os === "macos" ? "Meta" : "Control"}+${key}`;
}

export type CardListCommand = "copy-cards" | "paste-cards" | "select-all-cards";

export function cardListShortcut(event: KeyboardEvent, os: string): CardListCommand | null {
  const modifier = os === "macos" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!modifier || event.altKey || event.shiftKey || event.isComposing || event.defaultPrevented) return null;
  switch (event.key.toLowerCase()) {
    case "a": return "select-all-cards";
    case "c": return "copy-cards";
    case "v": return "paste-cards";
    default: return null;
  }
}
