import type { CardListEntry } from "./api";

type FieldPath = (string | null)[];
export type CardColumn = {
  id: string;
  label: string;
  path: string;
  width: number;
  standard?: boolean;
  value: (card: CardListEntry) => unknown;
};

const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;

function defaultColumn(
  field: keyof CardListEntry | null, label: string, width: number,
  value: CardColumn["value"] = (card) => field && card[field],
): CardColumn {
  return {
    id: field ? JSON.stringify([field]) : "power-toughness",
    path: field ?? "power / toughness", label, width, standard: true, value,
  };
}

const defaults = [
  defaultColumn("name", "Name", 150),
  defaultColumn("manaCost", "Cost", 95),
  defaultColumn("manaValue", "Mana Value", 105),
  defaultColumn("type", "Type", 176),
  defaultColumn(null, "P/T", 65, ({ power, toughness }) => power || toughness ? `${power}/${toughness}` : ""),
  defaultColumn("rarity", "Rarity", 84),
  defaultColumn("number", "Number", 84),
  defaultColumn("colors", "Color", 72, ({ colors }) => colors.join("")),
];
export const nameColumn = defaults[0].id;
export const costColumn = defaults[1].id;

// MTGJSON Card (Set), Card (Token), and the studio's known card metadata.
// Additional paths are discovered from the full face documents.
const identifiers = `abuId cardKingdomEtchedId cardKingdomFoilId cardKingdomId cardsphereFoilId
  cardsphereId cardtraderId csiId mcmId mcmMetaId miniaturemarketId mtgArenaId mtgjsonFoilVersionId
  mtgjsonNonFoilVersionId mtgjsonV4Id mtgoFoilId mtgoId multiverseId scgId scryfallCardBackId
  scryfallId scryfallIllustrationId scryfallOracleId tcgplayerAlternativeFoilProductId
  tcgplayerEtchedProductId tcgplayerProductId tntId`;
const purchaseUrls = `cardKingdom cardKingdomEtched cardKingdomFoil cardmarket cardmarketFoil
  tcgplayer tcgplayerAlternativeFoil tcgplayerEtched`;
const skuIds = "etched foil nonfoil other signed";
const abilities = "boggled.crucible.structuredAbilities";
const knownFields = {
  "": `artist artistIds asciiName attractionLights availability boosterTypes borderColor cardParts
    colorIdentity colorIndicator colors convertedManaCost defense duelDeck edhrecRank edhrecSaltiness
    faceConvertedManaCost faceFlavorName faceManaValue faceName finishes flavorName flavorText
    foreignData frameEffects frameVersion hand hasAlternativeDeckLimit hasContentWarning identifiers
    isAlternative isFullArt isFunny isGameChanger isOnlineOnly isOversized isPromo isRebalanced
    isReprint isReserved isStorySpotlight isTextless isTimeshifted keywords language layout
    leadershipSkills legalities life loyalty manaCost manaValue name number orientation originalPrintings
    originalReleaseDate originalText originalType otherFaceIds power printings promoTypes purchaseUrls
    rarity rebalancedPrintings relatedCards rulings securityStamp setCode side signature skuIds
    sourceProducts subsets subtypes supertypes text tokenProducts toughness type types uuid variations
    watermark boggled`,
  identifiers,
  purchaseUrls,
  skuIds,
  legalities: `alchemy brawl commander duel explorer future gladiator historic historicbrawl legacy
    modern oathbreaker oldschool pauper paupercommander penny pioneer predh premodern standard
    standardbrawl timeless vintage`,
  leadershipSkills: "brawl commander oathbreaker",
  relatedCards: "reverseRelated spellbook tokens",
  sourceProducts: "etched foil nonfoil",
  "foreignData[]": "faceName flavorText identifiers language name skuIds text type uuid",
  "foreignData[].identifiers": identifiers,
  "foreignData[].skuIds": skuIds,
  "rulings[]": "date text",
  "tokenProducts[]": "identifiers purchaseUrls tokenParts uuid",
  "tokenProducts[].identifiers": identifiers,
  "tokenProducts[].purchaseUrls": purchaseUrls,
  "tokenProducts[].tokenParts[]": "faceAttribute uuid",
  boggled: "schemaVersion lore artDirection artPrompt designNotes artFile renderFile crucible stylesheet styling mseFields import",
  "boggled.import": "format sourceName automaticNumber warnings",
  "boggled.crucible": "template frameEffect structuredAbilities unstructuredText oracleText textStyles",
  "boggled.crucible.textStyles[]": "field text markup",
  [abilities]: "kind loyaltyAbilities chapters classLevels creatureLevels caseConditions prototype mutateCost",
  [`${abilities}.loyaltyAbilities[]`]: "cost text",
  [`${abilities}.chapters[]`]: "chapterNumbers text",
  [`${abilities}.classLevels[]`]: "level cost text",
  [`${abilities}.creatureLevels[]`]: "level rulesText power toughness",
  [`${abilities}.caseConditions`]: "toSolve solved",
  [`${abilities}.prototype`]: "manaCost power toughness",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function atPath(value: unknown, path: FieldPath, index = 0): unknown {
  if (index === path.length) return value;
  const key = path[index];
  if (key === null) return Array.isArray(value) ? value.map((item) => atPath(item, path, index + 1)) : undefined;
  return isObject(value) && Object.hasOwn(value, key) ? atPath(value[key], path, index + 1) : undefined;
}

function fieldLabel(key: string): string {
  const words = key.replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return words.replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())
    .replace(/\b(?:Id|Ids|Uuid|Sku|Url|Urls|Ascii|Edhrec|Mse)\b/g, (word) =>
      word === "Ids" ? "IDs" : word === "Urls" ? "URLs" : word.toUpperCase());
}

function pathName(path: FieldPath, label = false): string {
  let result = "";
  for (const key of path) {
    if (key === null) result += "[]";
    else result += (result ? (label ? " › " : ".") : "") + (key ? (label ? fieldLabel(key) : key) : '""');
  }
  return result;
}

function fieldColumn(path: FieldPath, id = JSON.stringify(path)): CardColumn {
  const [field] = path;
  return {
    id, label: pathName(path, true), path: pathName(path), width: path.length > 1 ? 205 : 142,
    value: (card) => path.length === 1 && (field === "power" || field === "toughness")
      ? card[field] : atPath(card.document, path),
  };
}

const knownColumns = new Map(defaults.map((column) => [column.id, column]));
for (const [group, fields] of Object.entries(knownFields)) {
  const parent: FieldPath = group ? group.split(".").flatMap((key) =>
    key.endsWith("[]") ? [key.slice(0, -2), null] : [key]) : [];
  for (const field of fields.split(/\s+/)) {
    const column = fieldColumn([...parent, field]);
    if (!knownColumns.has(column.id)) knownColumns.set(column.id, column);
  }
}

export function cardColumns(cards: CardListEntry[]): Map<string, CardColumn> {
  const columns = new Map(knownColumns);
  function discover(value: unknown, path: FieldPath) {
    if (Array.isArray(value)) {
      for (const item of value) discover(item, [...path, null]);
    } else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        const child = [...path, key];
        const id = JSON.stringify(child);
        if (!columns.has(id)) columns.set(id, fieldColumn(child, id));
        discover(item, child);
      }
    }
  }
  for (const card of cards) discover(card.document, []);
  return columns;
}

export function pickerColumns(columns: Map<string, CardColumn>, visible: CardColumn[]): CardColumn[] {
  const selected = new Set(visible.map(({ id }) => id));
  return [...visible, ...[...columns.values()].filter(({ id }) => !selected.has(id))
    .sort((left, right) => compare(left.label, right.label))];
}

export function cellText(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(cellText).filter(Boolean).join(", ");
  return isObject(value) ? JSON.stringify(value) : String(value);
}

type Sort = { id: string; direction: "ascending" | "descending" };
export type Grid = {
  visible: string[];
  widths: Record<string, number>;
  filters: Record<string, string>;
  sorts: Sort[];
};
export type GridChange =
  | { kind: "visible"; ids: string[] }
  | { kind: "reorder"; id: string; target: string }
  | { kind: "resize"; id: string; width: number }
  | { kind: "filter"; id: string; value: string }
  | { kind: "sort"; id: string };

export const initialGrid: Grid = { visible: defaults.map(({ id }) => id), widths: {}, filters: {}, sorts: [] };
export const minimumColumnWidth = 56;

// Horizontal offset for each column while one header is dragged.
// The dragged column uses its resting slot; the caller can follow the pointer instead.
export function columnDragShift(
  ids: readonly string[], widths: readonly number[], dragged: string, target: string | null,
): Record<string, number> {
  const shifts: Record<string, number> = {};
  if (!ids.includes(dragged) || ids.length !== widths.length) return shifts;
  const next = ids.filter((id) => id !== dragged);
  if (target && target !== dragged && ids.includes(target)) next.splice(ids.indexOf(target), 0, dragged);
  else next.splice(ids.indexOf(dragged), 0, dragged);
  const layout = new Map<string, number>();
  let left = 0;
  ids.forEach((id, index) => {
    layout.set(id, left);
    left += widths[index];
  });
  const widthOf = new Map(ids.map((id, index) => [id, widths[index]]));
  const preview = new Map<string, number>();
  left = 0;
  for (const id of next) {
    preview.set(id, left);
    left += widthOf.get(id) ?? 0;
  }
  for (const id of ids) shifts[id] = (preview.get(id) ?? 0) - (layout.get(id) ?? 0);
  return shifts;
}

export function columnAtTableX(
  ids: readonly string[], widths: readonly number[], x: number, ignore: string,
): string | null {
  let left = 0;
  for (let index = 0; index < ids.length; index += 1) {
    const right = left + widths[index];
    if (x >= left && x < right && ids[index] !== ignore) return ids[index];
    left = right;
  }
  return null;
}

export function visibleColumns(columns: Map<string, CardColumn>, grid: Grid): CardColumn[] {
  return grid.visible.map((id) => columns.get(id) ?? fieldColumn(JSON.parse(id) as FieldPath, id));
}

export function changeGrid(grid: Grid, change: GridChange): Grid {
  switch (change.kind) {
    case "visible": {
      const ids = new Set(change.ids);
      return {
        ...grid, visible: change.ids,
        filters: Object.fromEntries(Object.entries(grid.filters).filter(([id]) => ids.has(id))),
        sorts: grid.sorts.filter(({ id }) => ids.has(id)),
      };
    }
    case "reorder": {
      const index = grid.visible.indexOf(change.target);
      if (index < 0 || change.id === change.target || !grid.visible.includes(change.id)) return grid;
      const visible = grid.visible.filter((id) => id !== change.id);
      visible.splice(index, 0, change.id);
      return { ...grid, visible };
    }
    case "resize":
      return { ...grid, widths: { ...grid.widths, [change.id]: Math.max(minimumColumnWidth, change.width) } };
    case "filter": {
      const filters = { ...grid.filters };
      if (change.value) filters[change.id] = change.value;
      else delete filters[change.id];
      return { ...grid, filters };
    }
    case "sort": {
      const active = grid.sorts.find(({ id }) => id === change.id);
      if (!active) return { ...grid, sorts: [...grid.sorts, { id: change.id, direction: "ascending" }] };
      const sorts = active.direction === "ascending"
        ? grid.sorts.map((sort) => sort === active ? { ...sort, direction: "descending" as const } : sort)
        : grid.sorts.filter((sort) => sort !== active);
      return { ...grid, sorts };
    }
  }
}

type SortValue = { value: unknown; text: string };

function compareSortValues(left: SortValue, right: SortValue, sign: number) {
  if (!left.text || !right.text) return Number(!left.text) - Number(!right.text);
  if (typeof left.value === "number") {
    return sign * (typeof right.value === "number" ? left.value - right.value : -1);
  }
  if (typeof right.value === "number") return sign;
  return sign * compare(left.text, right.text);
}

export function matchingCards(cards: CardListEntry[], columns: CardColumn[], grid: Grid): CardListEntry[] {
  const filters = columns.flatMap(({ id, value }) => {
    const query = grid.filters[id]?.trim().toLocaleLowerCase();
    return query ? [{ query, value }] : [];
  });
  const matches = filters.length ? cards.filter((card) =>
    filters.every(({ value, query }) => cellText(value(card)).toLocaleLowerCase().includes(query))) : cards;
  const sorts = grid.sorts.flatMap(({ id, direction }) => {
    const column = columns.find((item) => item.id === id);
    return column ? [{ value: column.value, sign: direction === "ascending" ? 1 : -1 }] : [];
  });
  if (!sorts.length) sorts.push({ value: (card) => card.name, sign: 1 });
  const values = matches.map((card) => {
    const keys = sorts.map(({ value }) => {
      const key = value(card);
      return { value: key, text: cellText(key) };
    });
    return { card, keys };
  });
  return values.sort((left, right) => {
    for (const [index, { sign }] of sorts.entries()) {
      const order = compareSortValues(left.keys[index], right.keys[index], sign);
      if (order) return order;
    }
    return 0;
  }).map(({ card }) => card);
}
