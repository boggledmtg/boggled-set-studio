export type TextScope = "set" | "cards";
export type TextFieldDefinition = { key: string; label: string };
export type TextFields = Record<TextScope, TextFieldDefinition[]>;
export type TextDraftKey = `custom:${string}`;
export type TextDraft = Record<TextDraftKey, string>;
export type TextStudio = Record<string, unknown> & {
  customText?: Record<string, unknown>;
  textFields?: Partial<TextFields>;
};

export const defaultTextFields: TextFields = {
  set: [
    { key: "lore", label: "Lore" }, { key: "artDirection", label: "Art direction" }, { key: "notes", label: "Notes" },
  ],
  cards: [
    { key: "lore", label: "Lore" }, { key: "artDirection", label: "Art direction" }, { key: "designNotes", label: "Notes" },
  ],
};

export function definitionsFromStudio(studio?: TextStudio): TextFields {
  const definitions = (scope: TextScope) => {
    const fields = studio?.textFields?.[scope];
    return Array.isArray(fields) && fields.every((field) =>
      typeof field?.key === "string" && typeof field.label === "string") ? fields : defaultTextFields[scope];
  };
  return { set: definitions("set"), cards: definitions("cards") };
}

export function textDraftKey(key: string): TextDraftKey {
  return `custom:${key}`;
}

export function isTextDraftKey(key: string): key is TextDraftKey {
  return key.startsWith("custom:");
}

export function textDraft(studio: TextStudio | undefined, scope: TextScope): TextDraft {
  const draft: TextDraft = {};
  for (const [key, value] of Object.entries(studio?.customText ?? {})) {
    if (typeof value === "string") draft[textDraftKey(key)] = value;
  }
  for (const { key } of defaultTextFields[scope]) {
    const value = studio?.[key];
    if (typeof value === "string") draft[textDraftKey(key)] = value;
  }
  return draft;
}

export function textPatch(draft: TextDraft, previous: TextDraft, scope: TextScope): TextStudio {
  const studio: TextStudio = {};
  const customText: [string, string][] = [];
  for (const [key, value] of Object.entries(draft)) {
    if (!isTextDraftKey(key) || value === (previous[key] ?? "")) continue;
    const name = key.slice("custom:".length);
    if (defaultTextFields[scope].some(({ key }) => key === name)) studio[name] = value;
    else customText.push([name, value]);
  }
  if (customText.length) studio.customText = Object.fromEntries(customText);
  return studio;
}

export function preserveDraft<T extends Record<string, string>>(
  incoming: T, draft: T, saved: T, fields: TextFieldDefinition[],
): T {
  const active = new Set<string>(fields.map(({ key }) => textDraftKey(key)));
  const pending = Object.entries(draft).filter(([key, value]) =>
    value !== (saved[key] ?? "") && (!isTextDraftKey(key) || active.has(key)));
  return { ...incoming, ...Object.fromEntries(pending) };
}
