import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { createCard, initSet, installToken, readCards, session, tempDir, TINY_PNG } from "./support";

test.beforeEach(async ({ page }) => {
  await installToken(page);
});

test("centers the welcome branding, inverts the easel, and creates a managed set", async ({ page }) => {
  await page.goto("/?shell=1");
  const main = page.getByRole("main");
  const logo = main.locator(".welcome-easel");
  const heading = main.getByRole("heading", { name: "Boggled Set Studio" });
  await expect(logo).toHaveCSS("filter", "grayscale(1)");
  const logoBox = (await logo.boundingBox())!;
  const headingBox = (await heading.boundingBox())!;
  const mainBox = (await main.boundingBox())!;
  expect(logoBox.y + logoBox.height).toBeLessThan(headingBox.y);
  expect(Math.abs(logoBox.x + logoBox.width / 2 - mainBox.x - mainBox.width / 2)).toBeLessThan(1);
  await expect(heading).toHaveCSS("text-align", "center");
  await page.getByRole("button", { name: "Dark mode" }).click();
  await expect(logo).toHaveCSS("filter", "grayscale(1) invert(1)");
  await expect(page.locator(".titlebar .easel-icon")).toHaveCSS("filter", "grayscale(1) invert(1)");

  await page.getByRole("button", { name: "Supported import formats" }).hover();
  await expect(page.getByRole("tooltip")).toHaveText(/BSS set folders and Magic Set Editor/);
  expect(existsSync(join(session().home, "sets"))).toBe(true);
  const initialized = page.waitForResponse((response) => response.url().endsWith("/api/sets/init"));
  await main.getByRole("button", { name: "New Set", exact: true }).click();
  const { path } = await (await initialized).json() as { path: string };
  expect(dirname(path)).toBe(join(session().home, "sets"));
  expect(basename(path)).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  await expect(page).toHaveTitle("Untitled Set (SET)");
  await expect(page.getByRole("row", { name: /Grizzly Bear/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("img", { name: "Rendered Grizzly Bear" })).toBeVisible();
  const [starter] = readCards(path);
  expect(starter).toMatchObject({ name: "Grizzly Bear", type: "Creature — Bear", manaCost: "{1}{G}", power: "2", toughness: "2" });
  expect(starter.boggled).not.toHaveProperty("artFile");
  await page.getByRole("button", { name: "Set", exact: true }).click();
  const info = page.getByRole("region", { name: "Set Info" });
  const common = info.getByRole("img", { name: "Common set icon", exact: true });
  for (const rarity of ["Common", "Uncommon", "Rare", "Mythic"]) {
    await expect(info.getByRole("img", { name: `${rarity} set icon`, exact: true })).toBeVisible();
  }
  const defaultCommon = await common.getAttribute("src");
  await info.getByLabel("Upload common set icon").setInputFiles({
    name: "icon.png", mimeType: "image/png", buffer: TINY_PNG,
  });
  await expect(common).toHaveAttribute("src", /^data:image\/png;base64,/);
  const relative = join(path, "symbols", "set-common.png");
  expect(existsSync(relative)).toBe(false);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Undo", exact: true }).click();
  await expect(common).toHaveAttribute("src", defaultCommon!);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Redo", exact: true }).click();
  await expect(common).toHaveAttribute("src", /^data:image\/png;base64,/);
  const save = page.getByRole("button", { name: "Save set", exact: true });
  await save.click();
  await expect(save).toBeDisabled();
  expect(readFileSync(relative)).toEqual(TINY_PNG);

  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Close set" }).click();
  const tile = page.getByRole("region", { name: "Recently Opened" }).locator("button").first();
  const rows = tile.locator(".recent-set-info > span");
  await expect(rows).toHaveText(["Untitled Set (SET) - 1 card", `Last opened ${await page.evaluate(() => new Date().toLocaleDateString())}`]);
  await expect(rows.first().locator("em")).toHaveText("1 card");
  await expect(tile.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
  await tile.click();
  await expect(page).toHaveTitle("Untitled Set (SET)");
});

test("opens supported folders through the same picker and displays single-column recent tiles", async ({ page }) => {
  const first = await initSet("Alphabetical", "AZO");
  await createCard(first, { name: "Zebras", number: "1" });
  await createCard(first, { name: "Aardvark", number: "2" });
  const empty = await initSet("Empty Import", "EMP");
  await page.goto("/");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Import set" });
  await picker.getByRole("textbox", { name: "File or folder path" }).fill(dirname(empty));
  await picker.getByRole("button", { name: "Go to folder" }).click();
  const folder = picker.getByRole("treeitem", { name: "set", exact: true });
  await folder.click();
  await expect(folder).toHaveAttribute("aria-selected", "true");
  await folder.press("ArrowRight");
  await expect(picker.getByRole("treeitem", { name: "set.json", exact: true })).toBeVisible();
  await picker.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveTitle("Empty Import (EMP)");
  await expect(page.getByRole("row", { name: /Grizzly Bear/ })).toHaveAttribute("aria-selected", "true");
  expect(readCards(empty)).toHaveLength(1);

  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Close set", exact: true }).click();
  const tiles = page.getByRole("region", { name: "Recently Opened" }).locator(".recent-set");
  const newest = tiles.first();
  const alphabetical = tiles.filter({ hasText: "Alphabetical (AZO)" });
  await expect(newest.locator(".recent-set-info > span").first()).toHaveText("Empty Import (EMP) - 1 card");
  await expect(alphabetical.locator("em")).toHaveText("2 cards");
  const one = (await newest.boundingBox())!;
  const two = (await alphabetical.boundingBox())!;
  expect(two.x).toBe(one.x);
  expect(two.width).toBe(one.width);
  expect(two.y).toBeGreaterThan(one.y);
  const icon = (await newest.locator("img").boundingBox())!;
  const text = (await newest.locator(".recent-set-info").boundingBox())!;
  expect(icon.x).toBeLessThan(text.x);
  expect(Math.abs(icon.height - text.height)).toBeLessThan(1);

  await alphabetical.click();
  await expect(page).toHaveTitle("Alphabetical (AZO)");
  await expect(page.getByRole("row", { name: /Aardvark/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Aardvark");
});

test("reports invalid folders and files in an error dialog", async ({ page }) => {
  const dir = tempDir();
  const invalid = join(dir, "broken");
  mkdirSync(invalid);
  writeFileSync(join(invalid, "set.json"), "{}");
  const invalidPackage = join(dir, "fake.mse-set");
  const unsupported = join(dir, "unsupported.txt");
  writeFileSync(invalidPackage, "invalid");
  writeFileSync(unsupported, "unsupported");
  await page.goto("/");
  for (const source of [invalid, invalidPackage, unsupported]) {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Import set" });
    await picker.getByRole("textbox", { name: "File or folder path" }).fill(source);
    await picker.getByRole("button", { name: "Open", exact: true }).click();
    const error = page.getByRole("alertdialog", { name: "Import failed" });
    await expect(error).toContainText("This file or folder is not a supported BSS set folder or MSE set file.");
    await error.getByRole("button", { name: "OK" }).click();
  }
});
