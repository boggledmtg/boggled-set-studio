import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { CardListEntry } from "../src/api";
import { cardColumns } from "../src/card-columns";
import { rowTextStorageKey, rowTone, type RowTone } from "../src/row-text";
import { api, createCard, initSet, installToken, openSet, readCards } from "./support";

function channel(value: number): number {
  const amount = value / 255;
  return amount <= 0.04045 ? amount / 12.92 : ((amount + 0.055) / 1.055) ** 2.4;
}

function contrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const color = Number.parseInt(hex.slice(1), 16);
    return 0.2126 * channel(color >> 16) + 0.7152 * channel((color >> 8) & 255) + 0.0722 * channel(color & 255);
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function cssVars(css: string, header: string): Record<string, string> {
  const start = css.indexOf(header);
  if (start < 0) throw new Error(`missing ${header}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const vars: Record<string, string> = {};
  for (const match of css.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})/g)) {
    vars[match[1]] = match[2].toLowerCase();
  }
  return vars;
}

function entry(colors: string[]): CardListEntry {
  return {
    folder: "cards", uuid: "tone", revision: "1", name: "Tone", manaCost: "", manaValue: 0,
    type: "Creature", power: "", toughness: "", rarity: "common", number: "1",
    colors, layout: "normal", supported: true, side: "a", otherFaceIds: [],
    document: { colors },
  };
}

test("row tone follows the color column and stays readable", () => {
  expect(rowTone([])).toBe("colorless");
  expect(rowTone(["C"])).toBe("colorless");
  expect(rowTone(["W"])).toBe("w");
  expect(rowTone(["u"])).toBe("u");
  expect(rowTone(["B"])).toBe("b");
  expect(rowTone(["R"])).toBe("r");
  expect(rowTone(["G", "G"])).toBe("g");
  expect(rowTone(["W", "C"])).toBe("w");
  expect(rowTone(["U", "W"])).toBe("gold");
  expect(rowTone(["W", "U", "B", "R", "G"])).toBe("gold");

  const color = cardColumns([entry(["U", "W"])]).get(JSON.stringify(["colors"]));
  expect(color?.value(entry(["U", "W"]))).toBe("UW");
  expect(color?.value(entry(["W", "U", "B", "R", "G"]))).toBe("WUBRG");
  expect(color?.value(entry([]))).toBe("");

  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const themes = {
    light: cssVars(css, ":root {"),
    dark: cssVars(css, ':root[data-theme="dark"] {'),
  };
  const tones: RowTone[] = ["w", "u", "b", "r", "g", "gold", "colorless"];
  const lightMse: Record<string, string> = {
    "--row-w": "#9c825a",
    "--row-u": "#0040a8",
    "--row-b": "#000000",
    "--row-r": "#a80000",
    "--row-g": "#00a800",
    "--row-gold": "#826e00",
    "--row-colorless": "#6d3e27",
  };
  for (const [name, paint] of Object.entries(lightMse)) {
    expect(themes.light[name]).toBe(paint);
  }
  expect(new Set(Object.values(lightMse)).size).toBe(Object.keys(lightMse).length);
  const darkTones = tones.map((tone) => themes.dark[`--row-${tone}`]);
  expect(themes.dark["--row-colorless"]).toBe("#d7a57a");
  expect(new Set(darkTones).size).toBe(tones.length);
  for (const tone of tones) {
    const paint = themes.dark[`--row-${tone}`];
    expect(paint, `dark ${tone}`).not.toBe(themes.dark["--ink"]);
    for (const background of ["--surface", "--row-hover", "--selection"]) {
      expect(contrast(paint, themes.dark[background]), `dark ${tone} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  }
  const light = themes.light;
  expect(contrast(light["--row-w"], "#ffffff")).toBeLessThan(contrast(light["--row-gold"], "#ffffff"));
  expect(css).toContain('html:not([data-row-text="plain"])');
  expect(css).toContain("td[data-cost]");
  expect(css).toContain(".face-side { color: inherit; }");
});

function list(page: Page) {
  return page.getByRole("region", { name: "Card List" });
}

function cardRow(page: Page, name: string) {
  return list(page).getByRole("row", { name: new RegExp(name) });
}

async function variableColor(page: Page, name: string) {
  return page.evaluate((variable) => {
    const probe = document.createElement("span");
    probe.style.color = `var(${variable})`;
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, name);
}

async function textColor(cell: Locator) {
  return cell.evaluate((node) => getComputedStyle(node).color);
}

async function expectRow(page: Page, name: string, tone: RowTone, colorText: string) {
  const card = cardRow(page, name);
  await expect(card).toHaveAttribute("data-tone", tone);
  const paint = await variableColor(page, `--row-${tone}`);
  await expect.poll(() => textColor(card.getByRole("cell").nth(0))).toBe(paint);
  await expect.poll(() => textColor(card.getByRole("cell").nth(3))).toBe(paint);
  await expect.poll(() => textColor(card.getByRole("cell").nth(7))).toBe(paint);
  await expect(card.getByRole("cell").nth(7)).toHaveText(colorText);
  await expect.poll(() => textColor(card.getByRole("cell").nth(1))).toBe(await variableColor(page, "--ink"));
}

test.describe("card list row color", () => {
  test.beforeEach(async ({ page }) => {
    await installToken(page);
  });

  test("colors each row from the color column in both themes", async ({ page }) => {
    const setPath = await initSet("Row colors", "ROW");
    await createCard(setPath, { name: "White", type: "Creature", manaCost: "{W}" });
    await createCard(setPath, { name: "Blue", type: "Creature", manaCost: "{U}" });
    await createCard(setPath, { name: "Black", type: "Creature", manaCost: "{B}" });
    await createCard(setPath, { name: "Red", type: "Creature", manaCost: "{R}" });
    await createCard(setPath, { name: "Green", type: "Creature", manaCost: "{G}" });
    await createCard(setPath, { name: "Azorius", type: "Creature", manaCost: "{W}{U}" });
    await createCard(setPath, { name: "Prism", type: "Creature", manaCost: "{W}{U}{B}{R}{G}" });
    await createCard(setPath, { name: "Relic", type: "Artifact", manaCost: "{2}", text: "Gain {R}." });
    await createCard(setPath, { name: "Front", type: "Creature", manaCost: "{U}" });
    await createCard(setPath, { name: "Back", type: "Creature", manaCost: "{U}" });
    const faces = readCards(setPath);
    const front = faces.find((card) => card.name === "Front");
    const back = faces.find((card) => card.name === "Back");
    writeFileSync(join(setPath, "cards", `${String(front?.uuid)}.json`), JSON.stringify({
      ...front, side: "a", otherFaceIds: [back?.uuid],
    }));
    writeFileSync(join(setPath, "cards", `${String(back?.uuid)}.json`), JSON.stringify({
      ...back, side: "b", otherFaceIds: [front?.uuid],
    }));
    await api("/api/cards", {
      method: "POST", set: setPath,
      body: { name: "Soldier", layout: "token", colors: ["W", "U"] },
    });

    await openSet(page, setPath, "Row colors");
    await expect(page.locator("html")).toHaveAttribute("data-row-text", "colored");
    await expectRow(page, "White", "w", "W");
    await expectRow(page, "Blue", "u", "U");
    await expectRow(page, "Black", "b", "B");
    await expectRow(page, "Red", "r", "R");
    await expectRow(page, "Green", "g", "G");
    await expectRow(page, "Azorius", "gold", "WU");
    await expectRow(page, "Prism", "gold", "WUBRG");
    await expectRow(page, "Relic", "colorless", "");
    await expectRow(page, "Soldier", "gold", "WU");
    await expectRow(page, "Front", "u", "U");
    const side = cardRow(page, "Front").locator(".face-side");
    await expect(side).toHaveText(" (A)");
    await expect.poll(() => textColor(side)).toBe(await variableColor(page, "--row-u"));

    await cardRow(page, "White").click();
    await expect(cardRow(page, "White")).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => textColor(cardRow(page, "White").getByRole("cell").nth(0)))
      .toBe(await variableColor(page, "--row-w"));
    await cardRow(page, "Blue").hover();
    await expect.poll(() => textColor(cardRow(page, "Blue").getByRole("cell").nth(0)))
      .toBe(await variableColor(page, "--row-u"));

    await page.getByRole("button", { name: "Dark mode" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expectRow(page, "White", "w", "W");
    await expectRow(page, "Black", "b", "B");
    await expectRow(page, "Azorius", "gold", "WU");
    await expectRow(page, "Relic", "colorless", "");
    await expect.poll(() => textColor(cardRow(page, "White").getByRole("cell").nth(0)))
      .toBe(await variableColor(page, "--row-w"));

    await page.evaluate(() => { document.documentElement.dataset.rowText = "plain"; });
    await expect.poll(() => textColor(cardRow(page, "White").getByRole("cell").nth(0)))
      .toBe(await variableColor(page, "--ink"));
    await expect.poll(() => textColor(cardRow(page, "Azorius").getByRole("cell").nth(3)))
      .toBe(await variableColor(page, "--ink"));
    await expect.poll(() => textColor(side)).toBe(await variableColor(page, "--muted"));

    await page.evaluate(() => { document.documentElement.dataset.rowText = "colored"; });
    await expect.poll(() => textColor(cardRow(page, "White").getByRole("cell").nth(0)))
      .toBe(await variableColor(page, "--row-w"));
    await page.getByRole("button", { name: "Dark mode" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.evaluate((key) => localStorage.setItem(key, "plain"), rowTextStorageKey);
    await openSet(page, setPath, "Row colors");
    await expect(page.locator("html")).toHaveAttribute("data-row-text", "plain");
    await expect.poll(() => textColor(cardRow(page, "Red").getByRole("cell").nth(0)))
      .toBe(await variableColor(page, "--ink"));
    await page.evaluate((key) => localStorage.removeItem(key), rowTextStorageKey);
    await openSet(page, setPath, "Row colors");
    await expect(page.locator("html")).toHaveAttribute("data-row-text", "colored");
    await expectRow(page, "Green", "g", "G");

    await cardRow(page, "Green").click();
    await page.getByRole("textbox", { name: "Mana cost", exact: true }).fill("{W}{U}");
    const green = cardRow(page, "Green");
    await expect(green.getByRole("cell").nth(7)).toHaveText("WU");
    await expect(green).toHaveAttribute("data-tone", "gold");
    await expect.poll(() => textColor(green.getByRole("cell").nth(0))).toBe(await variableColor(page, "--row-gold"));
    await expect.poll(() => textColor(green.getByRole("cell").nth(1))).toBe(await variableColor(page, "--ink"));
  });
});
