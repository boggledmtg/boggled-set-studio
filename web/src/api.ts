import { mapAbilityText, markupFor, plainText, type TextStyle } from "../text-format.mjs";
import { formatRules, isTokenFace, parsedRules, supportsLayout, type CrucibleOptions } from "./layouts";
import type { SetIcons, SetRarity } from "./set-icons";
import { isTextDraftKey, textDraft, textPatch, type TextDraft, type TextScope, type TextStudio } from "./text-fields";

export type RecentSet = {
  path: string;
  name: string;
  code: string;
  cards: number;
  lastModified: string | number;
  lastOpened: number | null;
  icon: string | null;
};

export type ImportEntry = { name: string; path: string; directory: boolean };
export type ImportDirectory = {
  path: string;
  parent: string | null;
  locations: { name: string; path: string }[];
  entries: ImportEntry[];
};

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type CardSummary = {
  folder: string;
  uuid: string;
  revision: string;
  name: string;
  manaCost: string;
  manaValue: number;
  type: string;
  power: string;
  toughness: string;
  rarity: string;
  number: string;
  colors: string[];
  layout: string;
  supported: boolean;
  side: string;
  otherFaceIds: string[];
};

export type CardDocument = Record<string, unknown> & {
  uuid?: string;
  name?: string;
  layout?: string;
  manaCost?: string;
  manaValue?: number;
  type?: string;
  types?: string[];
  text?: string;
  flavorText?: string;
  power?: string;
  toughness?: string;
  rarity?: string;
  number?: string;
  artist?: string;
  loyalty?: string;
  defense?: string;
  colorIndicator?: string[];
  colors?: string[];
  boggled?: TextStudio & { artFile?: string; renderFile?: string; crucible?: CrucibleOptions };
};

export type CardListEntry = CardSummary & { document: CardDocument };

export type SetDocument = Record<string, unknown> & {
  name?: string;
  code?: string;
  boggled?: TextStudio & { designBrief?: string };
};

export type Draft = {
  name: string;
  manaCost: string;
  type: string;
  text: string;
  flavorText: string;
  power: string;
  toughness: string;
  rarity: string;
  number: string;
  artist: string;
  layout: string;
  loyalty: string;
  defense: string;
  colorIndicator: string;
  colors: string;
  template: string;
  frameEffect: string;
  rulesData: string;
} & TextDraft;

export type SetDraft = {
  name: string;
  code: string;
  designBrief: string;
} & TextDraft;

export function isSupported(card: CardDocument): boolean {
  return supportsLayout(card.layout ?? "normal");
}

export function draftFromCard(card: CardDocument): Draft {
  const options = card.boggled?.crucible;
  const template = options?.template ?? "";
  const raw = card.text ?? "";
  const parsed = parsedRules(raw, card.type ?? "", template || card.layout || "");
  const structured = options?.structuredAbilities;
  const parsedText = parsed.unstructuredAbilities?.join("\n") ?? "";
  const storedText = options?.unstructuredText ?? parsedText;
  // A direct edit to oracle text takes precedence over previously saved structured fields.
  const matches = structured && options?.oracleText === raw;
  const abilities = matches ? structured : parsed.structuredAbilities;
  const separate = abilities && !["none", "fuse", "room"].includes(abilities.kind);
  const styles = options?.textStyles ?? [];
  const styled = (field: string, text: string) => markupFor(styles, field, text)
    .replace(/<(\/?)em>/gi, "<$1i>").replace(/<(\/?)strong>/gi, "<$1b>");
  return {
    ...textDraft(card.boggled, "cards"),
    name: card.name ?? "",
    manaCost: card.manaCost ?? "",
    type: card.type ?? "",
    text: styled("text", separate ? (matches ? storedText : parsedText) : raw),
    rulesData: separate ? JSON.stringify(mapAbilityText(abilities, styled)) : "",
    layout: card.layout ?? "normal",
    loyalty: card.loyalty ?? "",
    defense: card.defense ?? "",
    colorIndicator: Array.isArray(card.colorIndicator) ? card.colorIndicator.join("") : "",
    colors: (card.colors ?? []).join(""),
    template,
    frameEffect: options?.frameEffect?.join(",") ?? "",
    flavorText: styled("flavorText", card.flavorText ?? ""),
    power: card.power ?? "",
    toughness: card.toughness ?? "",
    rarity: card.rarity ?? "common",
    number: card.number ?? "",
    artist: card.artist ?? "",
  };
}

export function draftFromSet(set: SetDocument): SetDraft {
  return {
    ...textDraft(set.boggled, "set"),
    name: set.name ?? "",
    code: set.code ?? "",
    designBrief: set.boggled?.designBrief ?? "",
  };
}

export function sameDraft<T extends Record<string, string>>(left: T, right: T): boolean {
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .every((key) => (left[key] ?? "") === (right[key] ?? ""));
}

export function sameCardAppearance(left: Draft, right: Draft): boolean {
  return (Object.keys(left) as (keyof Draft)[]).every((key) => isTextDraftKey(key) || left[key] === right[key]);
}

function cardPatch(draft: Draft, studio: TextStudio = {}) {
  const { rulesData, frameEffect, template, text, flavorText, colorIndicator, colors, ...fields } = draft;
  const textStyles: TextStyle[] = [];
  const extract = (field: string, markup: string) => {
    const text = plainText(markup);
    if (markup !== text) textStyles.push({ field, text, markup });
    return text;
  };
  const structuredAbilities = mapAbilityText(rulesData ? JSON.parse(rulesData) : undefined, extract);
  const rules = extract("text", text);
  const flavor = extract("flavorText", flavorText);
  const oracleText = formatRules(rules, structuredAbilities);
  return {
    ...Object.fromEntries(Object.entries(fields).filter(([key]) => !isTextDraftKey(key))),
    colorIndicator: [...new Set(colorIndicator.toUpperCase().match(/[WUBRG]/g) ?? [])],
    ...(isTokenFace(draft.layout, draft.type) ? { colors: [...colors] } : {}),
    text: oracleText,
    flavorText: flavor,
    boggled: {
      ...studio,
      crucible: {
        template: template || null,
        frameEffect: frameEffect ? frameEffect.split(",") : null,
        structuredAbilities: structuredAbilities ?? null,
        unstructuredText: structuredAbilities ? rules : null,
        oracleText: structuredAbilities ? oracleText : null,
        textStyles,
      },
    },
  };
}

function joinUrl(base: string, path: string): string {
  if (!base) return path;
  return `${base.replace(/\/$/, "")}${path}`;
}

async function fail(response: Response): Promise<never> {
  const text = await response.text();
  let message = text || response.statusText;
  try {
    const body = JSON.parse(text) as { error?: string };
    if (body.error) message = body.error;
  } catch {
    /* the body was not JSON */
  }
  throw new ApiError(response.status, message);
}

export class Client {
  constructor(
    private token: string,
    private base: string,
  ) {}

  private headers(set?: string, revision?: string): Headers {
    const headers = new Headers();
    if (this.token) headers.set("Authorization", `Bearer ${this.token}`);
    if (set) {
      headers.set("X-Boggled-Set", set);
      headers.set("X-Boggled-Workspace", "editor");
    }
    if (revision) headers.set("If-Match", revision);
    return headers;
  }

  private async send(path: string, init: RequestInit, set?: string, revision?: string): Promise<Response> {
    const headers = this.headers(set, revision);
    if (init.body) headers.set("Content-Type", "application/json");
    const response = await fetch(joinUrl(this.base, path), { ...init, headers });
    if (!response.ok) await fail(response);
    return response;
  }

  private async json<T>(path: string, init: RequestInit, set?: string, revision?: string): Promise<T> {
    const response = await this.send(path, init, set, revision);
    return (await response.json()) as T;
  }

  async open(path: string): Promise<string> {
    const body = await this.json<{ path: string }>("/api/sets/open", {
      method: "POST",
      body: JSON.stringify({ path }),
    });
    return body.path;
  }

  health(signal: AbortSignal): Promise<{ os: string }> {
    return this.json("/api/health", { method: "GET", signal });
  }

  workspace(set: string): Promise<{ dirty: boolean; hasCopiedCards: boolean }> {
    return this.json("/api/workspace", { method: "GET" }, set);
  }

  saveWorkspace(set: string): Promise<{ dirty: boolean; replaced: string[]; setRevision: string | null }> {
    return this.json("/api/workspace/save", { method: "POST" }, set);
  }

  discardWorkspace(set: string): Promise<{ dirty: boolean }> {
    return this.json("/api/workspace/discard", { method: "POST" }, set);
  }

  async init(path?: string, name?: string, code?: string): Promise<string> {
    const body = await this.json<{ path: string }>("/api/sets/init", {
      method: "POST",
      body: JSON.stringify({ path, name, code }),
    });
    return body.path;
  }

  async close(path: string): Promise<void> {
    await this.json("/api/sets/close", { method: "POST", body: JSON.stringify({ path }) });
  }

  browseImport(path: string | undefined, signal: AbortSignal): Promise<ImportDirectory> {
    const query = path ? `?path=${encodeURIComponent(path)}` : "";
    return this.json(`/api/import/browse${query}`, { method: "GET", signal });
  }

  async importPath(source: string): Promise<string> {
    const body = await this.json<{ setPath: string }>("/api/import", {
      method: "POST", body: JSON.stringify({ source, format: "auto" }),
    });
    return body.setPath;
  }

  async recentSets(signal: AbortSignal): Promise<RecentSet[]> {
    return (await this.json<{ sets: RecentSet[] }>("/api/sets/recent", { method: "GET", signal })).sets;
  }

  async setIcons(set: string): Promise<SetIcons> {
    return (await this.json<{ icons: SetIcons }>("/api/set/icons", { method: "GET" }, set)).icons;
  }

  async putSetIcon(set: string, rarity: SetRarity, png: string): Promise<void> {
    await this.send(`/api/set/icons/${rarity}`, { method: "PUT", body: JSON.stringify({ png }) }, set);
  }

  async getSet(set: string): Promise<{ document: SetDocument; revision: string }> {
    const response = await this.send("/api/set", { method: "GET" }, set);
    return {
      document: (await response.json()) as SetDocument,
      revision: response.headers.get("x-revision") ?? "",
    };
  }

  async putSet(
    set: string,
    patch: { name: string; code: string; boggled: TextStudio },
    revision: string,
  ): Promise<{ document: SetDocument; revision: string }> {
    const response = await this.send("/api/set", { method: "PUT", body: JSON.stringify(patch) }, set, revision);
    return {
      document: (await response.json()) as SetDocument,
      revision: response.headers.get("x-revision") ?? "",
    };
  }

  async listCards(set: string): Promise<CardListEntry[]> {
    const body = await this.json<{ cards: CardListEntry[] }>("/api/cards?include=document", { method: "GET" }, set);
    return body.cards;
  }

  changeTextField(set: string, scope: TextScope, change: { label: string } | { key: string }): Promise<{ dirty: boolean }> {
    const path = `/api/text-fields/${scope}`;
    return "label" in change
      ? this.json(path, { method: "POST", body: JSON.stringify(change) }, set)
      : this.json(`${path}/${encodeURIComponent(change.key)}`, { method: "DELETE" }, set);
  }

  async createCard(set: string, layout: string): Promise<CardDocument> {
    const response = await this.send("/api/cards", {
      method: "POST", body: JSON.stringify({ layout }),
    }, set);
    return (await response.json()) as CardDocument;
  }

  async copyCards(set: string, ids: string[]): Promise<void> {
    await this.send("/api/workspace/cards/copy", { method: "POST", body: JSON.stringify({ ids }) }, set);
  }

  async pasteCards(set: string): Promise<string[]> {
    const body = await this.json<{ ids: string[] }>("/api/workspace/cards/paste", { method: "POST" }, set);
    return body.ids;
  }

  async getCard(set: string, uuid: string): Promise<{ card: CardDocument; revision: string }> {
    const response = await this.send(`/api/cards/${uuid}`, { method: "GET" }, set);
    return {
      card: (await response.json()) as CardDocument,
      revision: response.headers.get("x-revision") ?? "",
    };
  }

  async putCard(
    set: string,
    uuid: string,
    draft: Draft,
    previous: Draft,
    revision: string,
  ): Promise<{ card: CardDocument; revision: string }> {
    // A notes-only save should preserve the original render fields, including
    // absent fields for which the form displays editor defaults.
    const studio = textPatch(draft, previous, "cards");
    const patch = sameCardAppearance(draft, previous) ? { boggled: studio } : cardPatch(draft, studio);
    const response = await this.send(
      `/api/cards/${uuid}`,
      {
        method: "PUT",
        body: JSON.stringify(patch),
      },
      set,
      revision,
    );
    return {
      card: (await response.json()) as CardDocument,
      revision: response.headers.get("x-revision") ?? "",
    };
  }

  async deleteCard(set: string, uuid: string): Promise<void> {
    await this.json(`/api/cards/${uuid}`, { method: "DELETE" }, set);
  }

  async setArt(set: string, uuid: string, path: string, revision: string): Promise<{ card: CardDocument; revision: string }> {
    const response = await this.send(
      `/api/cards/${uuid}/art`,
      { method: "POST", body: JSON.stringify({ path }) },
      set,
      revision,
    );
    return {
      card: (await response.json()) as CardDocument,
      revision: response.headers.get("x-revision") ?? "",
    };
  }

  async picture(set: string, uuid: string, preview?: { draft: Draft; revision: string }) {
    let init: RequestInit = { method: "GET" };
    if (preview) {
      init = { method: "POST", body: JSON.stringify(cardPatch(preview.draft)) };
    }
    const response = await this.send(`/api/cards/${uuid}/picture`, init, set, preview?.revision);
    return { image: await response.blob(), revision: response.headers.get("x-revision") };
  }

  async exportSet(set: string, path: string): Promise<{ path: string; format: string }> {
    const body: { format: string; path?: string } = { format: "mtgjson" };
    if (path.trim()) body.path = path.trim();
    return this.json("/api/export", { method: "POST", body: JSON.stringify(body) }, set);
  }

  async undo(set: string): Promise<void> {
    await this.json("/api/history/undo", { method: "POST" }, set);
  }

  async redo(set: string): Promise<void> {
    await this.json("/api/history/redo", { method: "POST" }, set);
  }
}

export async function readEvents(
  clientBase: string,
  token: string,
  set: string,
  signal: AbortSignal,
  onEvent: (name: string, data: { dirty?: boolean; replaced?: string[] }) => void,
): Promise<void> {
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-Boggled-Set", set);
  const response = await fetch(joinUrl(clientBase, "/events"), { headers, signal });
  if (!response.ok || !response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split = buffer.indexOf("\n\n");
    while (split >= 0) {
      const raw = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      let name = "";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) name = line.slice(6).trim();
        if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (name) onEvent(name, data ? JSON.parse(data) : {});
      split = buffer.indexOf("\n\n");
    }
  }
}

export function socketUrl(base: string): string {
  if (!base) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/terminal`;
  }
  return `${base.replace(/^http/, "ws").replace(/\/$/, "")}/terminal`;
}
