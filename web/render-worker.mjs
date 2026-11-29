import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { renderCard } from "mtg-crucible";
import { parseAbilities, parseTypeLine } from "mtg-crucible/parser";
import { mapAbilityText, markupFor } from "./text-format.mjs";

// The pinned Crucible release uses the same asset lookup for every layout.
const require = createRequire(import.meta.url);
const platform = require(join(dirname(require.resolve("mtg-crucible")), "platform"));
const loadBundledImage = platform.loadAssetImage;
let setIcons = new Map();
platform.loadAssetImage = (path) => setIcons.get(path) ?? loadBundledImage(path);

const templates = new Set([
  "standard", "planeswalker", "planeswalker_tall", "saga", "class", "battle", "mutate", "prototype", "leveler",
]);

const pairedImages = new Set(["transform", "modal_dfc"]);
const emptyAbilities = {
  planeswalker: { kind: "planeswalker", loyaltyAbilities: [] },
  saga: { kind: "saga", chapters: [] },
  class: { kind: "class", classLevels: [] },
};

// Close each styled word before whitespace so line wrapping can split a span safely.
function encodeMarkup(markup) {
  let italic = 0;
  let bold = 0;
  return markup.split(/(<\/?(?:i|b|em|strong)>)/gi).map((piece) => {
    switch (piece.toLowerCase()) {
      case "<i>": case "<em>": italic++; return "";
      case "</i>": case "</em>": italic = Math.max(0, italic - 1); return "";
      case "<b>": case "<strong>": bold++; return "";
      case "</b>": case "</strong>": bold = Math.max(0, bold - 1); return "";
      default: {
        const style = Number(italic > 0) + Number(bold > 0) * 2;
        const marker = String.fromCharCode(0xE000 + style);
        return style ? piece.replace(/\S+/g, (word) => marker + word + "\uE000") : piece;
      }
    }
  }).join("");
}

function toCard({ face, art }) {
  const options = face.boggled?.crucible ?? {};
  const template = options.template === "normal" ? "standard" : (options.template || face.layout || "");
  const type = parseTypeLine(face.type);
  const kind = template.startsWith("planeswalker") || type.types.includes("planeswalker") ? "planeswalker" :
    ["saga", "class", "case"].find((item) => template === item || type.subtypes.some((subtype) => subtype.toLowerCase() === item));
  const styles = Array.isArray(options.textStyles) ? options.textStyles : [];
  const styleText = (field, text) => {
    const markup = markupFor(styles, field, text);
    return markup === text ? text : encodeMarkup(markup);
  };
  const abilities = options.structuredAbilities && options.oracleText === face.text
    ? { unstructuredAbilities: options.unstructuredText?.split("\n").filter(Boolean), structuredAbilities: options.structuredAbilities }
    : parseAbilities(face.text ?? "", kind);
  if (styles.length) {
    const ruleText = options.structuredAbilities && options.oracleText === face.text ? options.unstructuredText : face.text;
    if (abilities.unstructuredAbilities) {
      const body = abilities.unstructuredAbilities.join("\n");
      const styled = styleText("text", ruleText);
      const normalizedRules = ruleText?.split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
      abilities.unstructuredAbilities = normalizedRules === body && styled !== ruleText
        ? styled.split("\n").map((line) => line.trim()).filter(Boolean)
        : abilities.unstructuredAbilities.map((line) => styleText("text", line));
    }
    abilities.structuredAbilities = mapAbilityText(abilities.structuredAbilities, styleText);
  }
  if (!abilities.structuredAbilities && emptyAbilities[kind]) {
    abilities.structuredAbilities = emptyAbilities[kind];
  }
  const token = face.layout === "token" || face.layout === "double_faced_token" ||
    type.types.includes("token") || type.supertypes.includes("token");
  const indicator = token && Array.isArray(face.colors) ? face.colors : face.colorIndicator;
  const card = {
    name: face.name,
    typeLine: face.type,
    manaCost: face.manaCost,
    rarity: face.rarity,
    collectorNumber: face.number,
    setCode: face.setCode,
    artist: face.artist,
    flavorText: styleText("flavorText", face.flavorText),
    power: face.power,
    toughness: face.toughness,
    startingLoyalty: face.loyalty,
    battleDefense: face.defense,
    abilities,
    artUrl: art ? Buffer.from(art, "base64") : undefined,
    frameEffect: options.frameEffect,
    colorIndicator: Array.isArray(indicator) ? indicator.join(",") : indicator,
  };
  if (templates.has(template)) card.cardTemplate = template;
  return card;
}

const cache = new Map();
async function render({ front, back, linkType, showBack, icons = {} }) {
  const key = createHash("sha256").update(JSON.stringify({ front, back, linkType, icons })).digest("hex");
  let images = cache.get(key);
  if (!images) {
    const card = toCard(front);
    if (back) {
      card.linkType = linkType;
      card.linkedCard = toCard(back);
      if (!pairedImages.has(linkType)) card.cardTemplate = linkType;
    }
    try {
      setIcons = new Map(Object.entries(icons).map(([rarity, encoded]) => [
        `symbols/set/set-${rarity}.svg`,
        platform.loadImageBytes(Buffer.from(encoded, "base64")).catch(() => loadBundledImage(`symbols/set/set-${rarity}.svg`)),
      ]));
      const { frontFace, backFace } = await renderCard(card, { quality: "medium" });
      images = { frontFace, backFace };
    } finally {
      setIcons.clear();
    }
  }
  cache.delete(key);
  cache.set(key, images);
  if (cache.size > 8) cache.delete(cache.keys().next().value);
  return (showBack && images.backFace) || images.frontFace;
}

async function send(status, bytes) {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(bytes.length);
  header[4] = status;
  process.stdout.write(header);
  await new Promise((resolve, reject) => {
    process.stdout.write(bytes, (error) => error ? reject(error) : resolve());
  });
}

const requests = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const request of requests) {
  try {
    await send(0, await render(JSON.parse(request)));
  } catch (error) {
    await send(1, Buffer.from(error instanceof Error ? error.message : String(error)));
  }
}
