import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { installToken, session, tempDir, TINY_PNG } from "./support";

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
  await expect(tile).toContainText("Untitled Set (SET)");
  await expect(tile).toContainText("0 cards");
  await expect(tile).toContainText("Last modified");
  await expect(tile.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
  await tile.click();
  await expect(page).toHaveTitle("Untitled Set (SET)");
});

test("requires an import type and reports invalid sources", async ({ page }) => {
  const dir = tempDir();
  const invalid = join(dir, "broken");
  mkdirSync(invalid);
  writeFileSync(join(invalid, "set.json"), "{}");
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Select file or folder" });
  await input.fill(invalid);
  await input.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Choose an import type first.");
  await page.getByRole("button", { name: "BSS set folder" }).click();
  await input.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(/requires a name and code/);
  await page.getByRole("button", { name: "Browse" }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "MSE set file" }).click();
  await (await chooser).setFiles({ name: "fake.mse-set", mimeType: "application/zip", buffer: Buffer.from("invalid") });
  await expect(page.getByRole("alert")).toHaveText(/not an mse-set package/);
});
