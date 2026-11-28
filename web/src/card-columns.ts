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
  sort?: Sort;
};
export type GridChange =
  | { kind: "visible"; ids: string[] }
  | { kind: "reorder"; id: string; target: string }
  | { kind: "resize"; id: string; width: number }
  | { kind: "filter"; id: string; value: string }
  | { kind: "sort"; id: string };

export const initialGrid: Grid = { visible: defaults.map(({ id }) => id), widths: {}, filters: {} };
export const minimumColumnWidth = 56;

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
        sort: grid.sort && ids.has(grid.sort.id) ? grid.sort : undefined,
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
    case "filter":
      return { ...grid, filters: { ...grid.filters, [change.id]: change.value } };
    case "sort":
      return { ...grid, sort: grid.sort?.id !== change.id ? { id: change.id, direction: "ascending" } :
        grid.sort.direction === "ascending" ? { id: change.id, direction: "descending" } : undefined };
  }
}

export function matchingCards(cards: CardListEntry[], columns: CardColumn[], grid: Grid): CardListEntry[] {
  const filters = columns.flatMap(({ id, value }) => {
    const query = grid.filters[id]?.trim().toLocaleLowerCase();
    return query ? [{ query, value }] : [];
  });
  const matches = filters.length ? cards.filter((card) =>
    filters.every(({ value, query }) => cellText(value(card)).toLocaleLowerCase().includes(query))) : cards;
  const sort = grid.sort;
  const column = sort && columns.find(({ id }) => id === sort.id);
  if (!sort || !column) return matches;
  const sign = sort.direction === "ascending" ? 1 : -1;
  const values = matches.map((card) => {
    const value = column.value(card);
    return { card, value, text: cellText(value) };
  });
  return values.sort((left, right) => {
    if (!left.text || !right.text) return Number(!left.text) - Number(!right.text);
    const leftNumeric = typeof left.value === "number";
    const rightNumeric = typeof right.value === "number";
    if (leftNumeric && rightNumeric) return sign * (Number(left.value) - Number(right.value));
    if (leftNumeric !== rightNumeric) return sign * (leftNumeric ? -1 : 1);
    return sign * compare(left.text, right.text);
  }).map(({ card }) => card);
}
