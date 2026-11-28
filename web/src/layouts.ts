import type { TextStyle } from "../text-format.mjs";
import { formatAbilities, parseAbilities } from "mtg-crucible/parser";
import type { FrameEffect, ParsedAbilities, StructuredAbilities } from "mtg-crucible/parser";

export const layouts = [
  ["normal", "Standard"],
  ["planeswalker", "Planeswalker (up to three abilities)"],
  ["planeswalker_tall", "Planeswalker (four abilities)"],
  ["saga", "Saga"],
  ["class", "Class"],
  ["case", "Case"],
  ["battle", "Battle"],
  ["mutate", "Mutate"],
  ["prototype", "Prototype"],
  ["leveler", "Leveler"],
  ["adventure", "Adventure"],
  ["transform", "Transform"],
  ["modal_dfc", "Modal double-faced"],
  ["split", "Split"],
  ["fuse", "Fuse"],
  ["flip", "Flip"],
  ["aftermath", "Aftermath"],
  ["prepare", "Prepare"],
  ["omen", "Omen"],
  ["room", "Room"],
  ["token", "Token"],
] as const;

const linked = new Set([
  "adventure", "transform", "modal_dfc", "split", "fuse", "flip", "aftermath",
  "prepare", "omen", "room", "double_faced_token", "reversible_card",
]);

export const isTokenFace = (layout: string, type: string) =>
  layout === "token" || layout === "double_faced_token" || /\btoken\b/i.test(type.split(/\s[—-]\s/, 1)[0]);

export const isLinked = (layout: string) => linked.has(layout);
export const supportsLayout = (layout: string) => layout === "token" || isLinked(layout) ||
  layouts.some(([id]) => id === layout);
export const hasSeparateFaces = (layout: string) =>
  ["transform", "modal_dfc", "double_faced_token", "reversible_card"].includes(layout);
export const faceTemplates = layouts.slice(0, 10);

export type CrucibleOptions = {
  template?: string;
  frameEffect?: FrameEffect[];
  structuredAbilities?: StructuredAbilities;
  unstructuredText?: string;
  oracleText?: string;
  textStyles?: TextStyle[];
};

export function parsedRules(text: string, type: string, template: string): ParsedAbilities {
  const line = type.toLowerCase();
  const kind = template.startsWith("planeswalker") || /\bplaneswalker\b/.test(line) ? "planeswalker" :
    template === "saga" || /\bsaga\b/.test(line) ? "saga" :
    template === "class" || /\bclass\b/.test(line) ? "class" :
    template === "case" || /\bcase\b/.test(line) ? "case" : undefined;
  return parseAbilities(text, kind);
}

export function formatRules(text: string, structured: StructuredAbilities | undefined): string {
  if (!structured) return text;
  let special: string;
  switch (structured.kind) {
    case "leveler":
      special = structured.creatureLevels.map(({ level, power, toughness, rulesText }) =>
        [`LEVEL ${level[0]}${level[1] === 99 ? "+" : `-${level[1]}`}`, `${power}/${toughness}`, rulesText]
          .filter(Boolean).join("\n"),
      ).join("\n");
      break;
    case "case":
      special = [
        structured.caseConditions.toSolve && `To solve \u2014 ${structured.caseConditions.toSolve}`,
        structured.caseConditions.solved && `Solved \u2014 ${structured.caseConditions.solved}`,
      ].filter(Boolean).join("\n");
      break;
    case "mutate":
      special = structured.mutateCost && `Mutate ${structured.mutateCost}`;
      break;
    case "saga":
      special = formatAbilities({
        structuredAbilities: { ...structured, chapters: structured.chapters.filter(({ text }) => text) },
      });
      break;
    case "prototype":
      special = structured.prototype.manaCost ?
        formatAbilities({ structuredAbilities: structured }) : "";
      break;
    default:
      special = formatAbilities({ structuredAbilities: structured });
  }
  return [text, special].filter(Boolean).join("\n");
}
