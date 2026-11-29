import { createRequire } from "node:module";
import { readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { CardListEntry } from "../src/api";
import {
  cardColumns, changeGrid, costColumn, initialGrid, matchingCards, visibleColumns,
} from "../src/card-columns";
import { manaCostPieces, normalizeManaKey, type ManaPiece } from "../src/mana-pips";
import { createCard, initSet, installToken, openSet, readCards } from "./support";

const require = createRequire(import.meta.url);
const crucibleRoot = join(dirname(fileURLToPath(import.meta.url)), "../node_modules/mtg-crucible");
const { SYMBOL_MANIFEST } = require(join(crucibleRoot, "dist/symbol-manifest.js")) as {
  SYMBOL_MANIFEST: Record<string, string>;
};

function walkSvgs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return walkSvgs(path);
    return entry.name.endsWith(".svg") ? [path.replaceAll("\\", "/")] : [];
  });
}

function written(pieces: ManaPiece[]): string {
  return pieces.map((piece) => piece.kind === "text" ? piece.text : piece.token).join("");
}

function entry(name: string, manaCost: string): CardListEntry {
  return {
    folder: "cards", uuid: name, revision: "1", name, manaCost, manaValue: 0,
    type: "Creature", power: "", toughness: "", rarity: "common", number: "1",
    colors: [], layout: "normal", supported: true, side: "a", otherFaceIds: [],
    document: { name, manaCost },
  };
}

test("mana pips follow the pinned Crucible symbol set", () => {
  const files = walkSvgs(join(crucibleRoot, "assets/symbols"));
  const basenames = files.map((file) => file.split("/").pop()?.replace(/\.svg$/, "") ?? "");
  expect(new Set(basenames).size).toBe(basenames.length);
  expect(Object.keys(SYMBOL_MANIFEST).sort()).toEqual([...basenames].sort());
  for (const [key, path] of Object.entries(SYMBOL_MANIFEST)) {
    expect(path.split("/").pop()).toBe(`${key}.svg`);
  }

  const known = new Set(Object.keys(SYMBOL_MANIFEST));
  const accepts = (key: string) => known.has(key);
  for (const key of known) {
    const cost = `{${key.toUpperCase()}}`;
    expect(manaCostPieces(cost, accepts)).toEqual([
      { kind: "symbol", token: cost, key, hybrid: false },
    ]);
    expect(normalizeManaKey(key)).toBe(key);
  }

  const samples = [
    "{B}", "{C}", "{0}", "{20}", "{W/U}", "{2/R}", "{G/P}", "{U/B/P}", "{C/W}",
    "{S}", "{X}", "{T}", "{Q}", "{E}", "{Y}", "{Z}", "{P}", "{∞}", "{infinity}", "{INFINITY}",
    "{100}{H}{B}", "pay {2} {W/U}", "{U/W}", "",
  ];
  for (const cost of samples) expect(written(manaCostPieces(cost, accepts))).toBe(cost);
  expect(manaCostPieces("{W/U}", accepts)).toEqual([
    { kind: "symbol", token: "{W/U}", key: "wu", hybrid: true },
  ]);
  expect(manaCostPieces("{2/R}{G/P}{U/B/P}{C/W}", accepts).every((piece) =>
    piece.kind === "symbol" && piece.hybrid)).toBe(true);
  expect(manaCostPieces("{∞}", accepts)[0]).toMatchObject({ kind: "symbol", key: "inf" });
  expect(manaCostPieces("{INFINITY}", accepts)[0]).toMatchObject({ kind: "symbol", key: "inf" });
  expect(manaCostPieces("{100}{H}", accepts)).toEqual([
    { kind: "text", text: "{100}" }, { kind: "text", text: "{H}" },
  ]);
  expect(manaCostPieces("{U/W}", accepts)).toEqual([{ kind: "text", text: "{U/W}" }]);
  expect(manaCostPieces("{WU}", accepts)).toEqual([
    { kind: "symbol", token: "{WU}", key: "wu", hybrid: false },
  ]);
});

test("cost sorting and filtering keep the cost text", () => {
  const cards = [
    entry("Ten", "{10}"), entry("Two", "{2}"), entry("Black", "{B}"),
    entry("Hybrid", "{W/U}"), entry("Empty", ""),
  ];
  const columns = visibleColumns(cardColumns(cards), initialGrid);
  const sorted = changeGrid(initialGrid, { kind: "sort", id: costColumn });
  const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;
  const expected = [...cards].sort((left, right) => {
    if (!left.manaCost || !right.manaCost) return Number(!left.manaCost) - Number(!right.manaCost);
    return compare(left.manaCost, right.manaCost);
  }).map((card) => card.name);
  expect(matchingCards(cards, columns, sorted).map((card) => card.name)).toEqual(expected);
  const filtered = changeGrid(sorted, { kind: "filter", id: costColumn, value: "w/U" });
  expect(matchingCards(cards, columns, filtered).map((card) => card.name)).toEqual(["Hybrid"]);
  const black = changeGrid(initialGrid, { kind: "filter", id: costColumn, value: "{b}" });
  expect(matchingCards(cards, columns, black).map((card) => card.name)).toEqual(["Black"]);
});

const mixedCost = "{C}{2/R}{G/P}{U/B/P}{C/W}{S}{X}{T}{Q}{E}{0}{20}{Y}{Z}{P}{∞}";
const mixedSymbols = ["c", "2r", "gp", "ubp", "cw", "s", "x", "t", "q", "e", "0", "20", "y", "z", "p", "inf"];

function costCell(grid: Locator, name: string) {
  return grid.getByRole("row", { name: new RegExp(name) }).getByRole("cell").nth(1);
}

async function expectSymbol(cell: Locator, key: string, relative: string) {
  const img = cell.locator(`img[data-symbol="${key}"]`);
  await expect(img).toHaveCount(1);
  const src = decodeURIComponent(await img.getAttribute("src") ?? "");
  expect(src.includes(relative) || src.startsWith("data:image/svg+xml")).toBe(true);
}

async function openColumnFilter(page: Page, label: string) {
  await page.getByRole("region", { name: "Card List" }).getByRole("button", { name: `Filter ${label}`, exact: true }).click();
  return page.getByRole("textbox", { name: `Filter ${label}`, exact: true });
}

test.describe("cost column", () => {
  test.beforeEach(async ({ page }) => {
    await installToken(page);
  });

  test("shows Crucible mana pips in the cost column", async ({ page }) => {
  const setPath = await initSet("Pips", "PIP");
  await createCard(setPath, { name: "Black", type: "Creature", manaCost: "{B}" });
  await createCard(setPath, { name: "Azorius", type: "Creature", manaCost: "{W/U}" });
  await createCard(setPath, { name: "Ten", type: "Creature", manaCost: "{10}" });
  await createCard(setPath, { name: "Two", type: "Creature", manaCost: "{2}" });
  await createCard(setPath, { name: "Mixed", type: "Creature", manaCost: mixedCost });
  await createCard(setPath, { name: "Plain", type: "Creature", manaCost: "{100}{H}" });
  await createCard(setPath, { name: "Reversed", type: "Creature", manaCost: "{U/W}" });
  await createCard(setPath, { name: "Green", type: "Creature", manaCost: "{G}", text: "{B}{W/U}" });
  await createCard(setPath, { name: "Proto", type: "Artifact Creature", manaCost: "{R}" });
  const proto = readCards(setPath).find((card) => card.name === "Proto");
  const file = join(setPath, "cards", `${String(proto?.uuid)}.json`);
  const boggled = proto?.boggled as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({
    ...proto,
    boggled: {
      ...boggled,
      crucible: {
        structuredAbilities: {
          kind: "prototype",
          prototype: { manaCost: "{W/U}", power: "1", toughness: "1" },
        },
      },
    },
  }));
  await openSet(page, setPath, "Pips");
  const grid = page.getByRole("region", { name: "Card List" });

  const black = costCell(grid, "Black");
  await expect(black).toHaveText("{B}");
  await expectSymbol(black, "b", SYMBOL_MANIFEST.b);
  // Path command from the pinned black mana symbol, including when Vite inlines the SVG.
  expect(decodeURIComponent(await black.locator("img").getAttribute("src") ?? "")).toContain("m544.2");
  await expect.poll(() => black.locator("img").evaluate((image: HTMLImageElement) =>
    image.complete && image.naturalWidth > 0)).toBe(true);
  const tokenBox = await black.locator(".mana-cost-token").boundingBox();
  expect(tokenBox?.width ?? 0).toBeLessThanOrEqual(2);
  const pipBox = await black.locator(".mana-pip").boundingBox();
  expect(pipBox?.width ?? 0).toBeGreaterThan(12);

  const azorius = costCell(grid, "Azorius");
  await expectSymbol(azorius, "wu", SYMBOL_MANIFEST.wu);
  await expect(azorius.locator(".mana-pip-slot")).toHaveClass(/hybrid/);
  await expect(black.locator(".mana-pip-slot")).not.toHaveClass(/hybrid/);

  const mixed = costCell(grid, "Mixed");
  await expect(mixed).toHaveText(mixedCost);
  await expect.poll(() => mixed.locator("img").evaluateAll((imgs) =>
    imgs.map((img) => img.getAttribute("data-symbol")))).toEqual(mixedSymbols);
  await expect(mixed.locator(".hybrid")).toHaveCount(4);
  for (const key of mixedSymbols) await expectSymbol(mixed, key, SYMBOL_MANIFEST[key]);
  await expect.poll(() => mixed.locator("img").evaluateAll((imgs: HTMLImageElement[]) =>
    imgs.every((img) => img.complete && img.naturalWidth > 0))).toBe(true);

  await expect(costCell(grid, "Plain")).toHaveText("{100}{H}");
  await expect(costCell(grid, "Plain").locator("img")).toHaveCount(0);
  await expect(costCell(grid, "Reversed")).toHaveText("{U/W}");
  await expect(costCell(grid, "Reversed").locator("img")).toHaveCount(0);

  const filter = await openColumnFilter(page, "Cost");
  await filter.fill("{b}");
  await expect(grid.locator("tbody td:first-child")).toHaveText(["Black"]);
  await expect(costCell(grid, "Black").locator("img")).toHaveAttribute("data-symbol", "b");
  await filter.fill("2/r");
  await expect(grid.locator("tbody td:first-child")).toHaveText(["Mixed"]);
  await filter.fill("nope");
  await expect(grid.getByText("No matching cards")).toBeVisible();
  await filter.fill("");
  await expect(grid.locator("tbody tr")).toHaveCount(9);

  const before = await grid.locator("tbody tr").evaluateAll((rows) => rows.map((row) => ({
    name: row.cells[0]?.textContent ?? "",
    cost: row.cells[1]?.textContent ?? "",
  })));
  const sort = grid.getByRole("button", { name: "Sort by Cost", exact: true });
  await sort.click();
  const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;
  const expected = [...before].sort((left, right) => compare(left.cost, right.cost)).map((row) => row.name);
  await expect(grid.locator("tbody td:first-child")).toHaveText(expected);
  await expect(sort.locator("xpath=ancestor::th")).toHaveAttribute("aria-sort", "ascending");

  await page.keyboard.press("Escape");
  await costCell(grid, "Two").click();
  await page.keyboard.type("{b");
  await expect(grid.getByRole("row", { name: /Black/ })).toHaveAttribute("aria-selected", "true");

  await grid.getByRole("button", { name: "Reorder Name column" }).click({ button: "right" });
  const dialog = page.getByRole("dialog", { name: "Card list columns" });
  const prototype = "Boggled › Crucible › Structured Abilities › Prototype › Mana Cost";
  await dialog.getByRole("checkbox", { name: "Text", exact: true }).check();
  await dialog.getByRole("checkbox", { name: prototype, exact: true }).check();
  await dialog.getByRole("button", { name: "OK" }).click();
  const rules = grid.getByRole("cell", { name: "{B}{W/U}", exact: true });
  await expect(rules).toHaveText("{B}{W/U}");
  await expect(rules.locator("img")).toHaveCount(0);
  const hybrids = grid.getByRole("cell", { name: "{W/U}", exact: true });
  await expect(hybrids).toHaveCount(2);
  await expect(hybrids.locator("img")).toHaveCount(1);
  await expect(hybrids.locator("img")).toHaveAttribute("data-symbol", "wu");

  await page.getByRole("button", { name: "Dark mode" }).click();
  await expect.poll(() => black.locator("img").evaluate((img) => getComputedStyle(img).filter)).toBe("none");
  await page.getByRole("button", { name: "Dark mode" }).click();

  await grid.getByRole("row", { name: /Green/ }).click();
  await page.getByRole("textbox", { name: "Mana cost", exact: true }).fill("{R}{G}");
  await expect.poll(() => costCell(grid, "Green").locator("img").evaluateAll((imgs) =>
    imgs.map((img) => img.getAttribute("data-symbol")))).toEqual(["r", "g"]);
});
});
