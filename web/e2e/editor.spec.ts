import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  SAMPLE_SET,
  TINY_PNG,
  api,
  cardNames,
  createCard,
  initSet,
  installToken,
  openSet,
  readCards,
  tempDir,
  zipStore,
} from "./support";

test.beforeEach(async ({ page }) => {
  await installToken(page);
});

test("opens a set by typing its folder", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await openSet(page, setPath, "Lantern");
  await expect(page.getByText("0 selected")).toBeVisible();
  await expect(page.getByRole("tab", { name: "Cards" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Set info" })).toBeVisible();
});

test("uses the MTG fonts and shares the selected theme with detached panes", async ({ page }) => {
  const set = await initSet("Appearance", "APP");
  await openSet(page, set, "Appearance");
  const theme = page.getByRole("button", { name: "Dark mode" });
  const terminal = page.getByRole("region", { name: "Terminal" });
  await expect(theme).toHaveAttribute("aria-pressed", "false");
  await expect(theme).toHaveCSS("font-family", "Beleren, serif");
  await expect(terminal.locator(".xterm-rows")).toHaveCSS("font-family", "MPlantin, monospace");
  expect(await page.evaluate(async () => {
    const faces = await Promise.all([
      document.fonts.load("700 13px Beleren"),
      document.fonts.load("13px MPlantin"),
    ]);
    return faces.map((matches) => matches.map((face) => face.status));
  })).toEqual([["loaded"], ["loaded"]]);

  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card Fields" }).click();
  const detached = await popup;
  const fields = detached.getByRole("region", { name: "Card Fields" });
  await expect(fields).toHaveCSS("font-family", "MPlantin, serif");
  await expect(fields).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await theme.click();
  await expect(theme).toHaveAttribute("aria-pressed", "true");
  await expect(fields).toHaveCSS("background-color", "rgb(27, 27, 27)");
  await expect(terminal.locator(".xterm-viewport")).toHaveCSS("background-color", "rgb(27, 27, 27)");
  await detached.getByRole("button", { name: "Dock back Card Fields" }).click();
  await page.reload();
  await expect(theme).toHaveAttribute("aria-pressed", "true");
});

test("keeps the pane image current with unsaved edits", async ({ page }) => {
  const set = await initSet("Draft preview", "DPT");
  await createCard(set, { name: "Lantern Guard", type: "Creature" });
  await openSet(page, set, "Draft preview");
  await page.getByRole("row", { name: /Lantern Guard/ }).click();
  const preview = page.getByRole("region", { name: "Card Preview" });
  await expect(preview.getByRole("img", { name: "Rendered Lantern Guard" })).toBeVisible();
  await expect(preview.getByRole("textbox")).toHaveCount(0);
  const fields = page.getByRole("region", { name: "Card Fields" });
  let releaseSave!: () => void;
  const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });
  await page.route("**/api/cards/*", async (route) => {
    if (route.request().method() === "PUT") await saveGate;
    await route.continue();
  });
  try {
    await fields.getByRole("textbox", { name: "Name", exact: true }).fill("Lantern Captain");
    await expect(preview.getByRole("img", { name: "Rendered Lantern Captain" })).toBeVisible();
    expect(cardNames(set)).toEqual(["Lantern Guard"]);
  } finally {
    releaseSave();
  }
  await expect.poll(() => cardNames(set)).toEqual(["Lantern Captain"]);
});

test("resizes panes and docks a live preview and form back into the workspace", async ({ page }) => {
  const set = await initSet("Pane workspace", "PAN");
  await createCard(set, { name: "Lantern Guard", type: "Creature" });
  await openSet(page, set, "Pane workspace");
  await page.getByRole("row", { name: /Lantern Guard/ }).click();
  const preview = page.getByRole("region", { name: "Card Preview" });
  const original = (await preview.boundingBox())!.width;
  await page.getByRole("separator", { name: "Resize Card Preview and Card Fields" }).press("ArrowRight");
  await expect.poll(async () => (await preview.boundingBox())!.width).toBeGreaterThan(original);
  const previewOpened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card Preview" }).click();
  const detachedPreview = await previewOpened;
  await expect(detachedPreview.getByRole("img", { name: "Rendered Lantern Guard" })).toBeVisible();
  await expect(preview).toHaveCount(0);
  const fieldsOpened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card Fields" }).click();
  const detachedFields = await fieldsOpened;
  const name = detachedFields.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Lantern Captain");
  await expect(detachedPreview.getByRole("img", { name: "Rendered Lantern Captain" })).toBeVisible();
  await detachedFields.getByRole("button", { name: "Dock back Card Fields" }).click();
  await detachedPreview.close();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Lantern Captain");
  await expect(preview.getByRole("img", { name: "Rendered Lantern Captain" })).toBeVisible();
});

test("creates both faces of a linked card", async ({ page }) => {
  const set = await initSet("Linked cards", "LNK");
  await openSet(page, set, "Linked cards");
  await page.getByRole("button", { name: "New card" }).click();
  await page.getByLabel("Layout").selectOption("modal_dfc");
  await page.getByRole("button", { name: "Create card" }).click();
  await expect(page.getByRole("row", { name: /Second face/ })).toBeVisible();
  const preview = page.getByRole("region", { name: "Card Preview" });
  const fields = page.getByRole("region", { name: "Card Fields" });
  await fields.getByLabel("Card face").selectOption({ label: "Back: Second face" });
  await expect(preview.getByRole("img", { name: "Rendered Second face" })).toBeVisible();
  await expect(fields.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Second face");
  await preview.getByLabel("Card face").selectOption({ label: "Front: New Card" });
  await expect(preview.getByRole("img", { name: "Rendered New Card" })).toBeVisible();
  await expect(fields.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("New Card");
  const [first, second] = readCards(set);
  expect(first.otherFaceIds).toEqual([second.uuid]);
  expect(second.otherFaceIds).toEqual([first.uuid]);
});

test("updates the center row while typing before save or render can finish", async ({ page }) => {
  const set = await initSet("Live grid", "LGR");
  await createCard(set, { name: "Brass Owl", type: "Creature" });
  await openSet(page, set, "Live grid");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await expect(page.getByRole("img", { name: "Rendered Brass Owl" })).toBeVisible();
  let releaseRequests!: () => void;
  const pending = new Promise<void>(resolve => { releaseRequests = resolve; });
  await page.route("**/api/cards/**", async route => {
    if (route.request().method() !== "GET") await pending;
    await route.continue();
  });

  const name = page.getByRole("textbox", { name: "Name", exact: true });
  const row = page.getByRole("table").locator('tr[aria-selected="true"]');
  try {
    await name.press("End");
    await name.pressSequentially(" Scout");
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("Brass Owl Scout");
    expect(cardNames(set)).toEqual(["Brass Owl"]);
    await expect(row.getByRole("cell").first()).toHaveText("Brass Owl Scout", { timeout: 1500 });
  } finally {
    releaseRequests();
  }
});

test("edits a creature and updates the grid and preview", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Copper Owl");
  await page.getByRole("tab", { name: "Cards" }).click();
  await expect(page.getByRole("row", { name: /Copper Owl/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toHaveCount(0);
  const preview = page.getByRole("img", { name: "Rendered Copper Owl" });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect.poll(() => cardNames(setPath)).toEqual(["Copper Owl"]);
});

test("creates a creature", async ({ page }) => {
  const setPath = await initSet("Empty", "EMP");
  await openSet(page, setPath, "Empty");
  await page.getByRole("button", { name: "New card" }).click();
  await page.getByRole("button", { name: "Create card" }).click();
  await expect(page.getByRole("row", { name: /New Creature/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("New Creature");
  expect(cardNames(setPath)).toContain("New Creature");
});

test("deletes a card", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("button", { name: "Delete card" }).click();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toHaveCount(0);
  expect(cardNames(setPath)).not.toContain("Brass Owl");
});

test("sets an illustration from a path", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  const art = join(tempDir(), "owl.png");
  writeFileSync(art, TINY_PNG);
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await expect(page.getByRole("button", { name: "Set illustration" })).toBeEnabled();
  await page.getByRole("button", { name: "Set illustration" }).click();
  await page.getByRole("textbox", { name: "Illustration" }).fill(art);
  await page.getByRole("button", { name: "Use illustration" }).click();
  await expect(page.getByRole("status")).toContainText("Illustration set");
  const card = readCards(setPath).find((face) => face.name === "Brass Owl");
  const artFile = (card?.boggled as { artFile?: string } | undefined)?.artFile ?? "";
  expect(artFile).toMatch(/^art\/.+\.png$/);
  expect(readFileSync(join(setPath, ...artFile.split("/")))).toEqual(TINY_PNG);
});

test("edits the set name and design brief", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await openSet(page, setPath, "Lantern");
  await page.getByRole("tab", { name: "Set info" }).click();
  await page.getByRole("textbox", { name: "Design brief" }).fill("Lights in the gear");
  await page.getByRole("textbox", { name: "Set name" }).fill("Lanterns");
  await page.getByRole("tab", { name: "Cards" }).click();
  await expect(page.getByRole("heading", { name: "Lanterns", exact: true })).toBeVisible();
  const document = JSON.parse(readFileSync(join(setPath, "set.json"), "utf8")) as {
    name: string;
    boggled: { designBrief: string };
  };
  expect(document.name).toBe("Lanterns");
  expect(document.boggled.designBrief).toBe("Lights in the gear");
});

test("imports an mse-set package", async ({ page }) => {
  const dir = tempDir();
  const source = join(dir, "sample.mse-set");
  const dest = join(dir, "Steam");
  writeFileSync(source, zipStore([{ name: "set", data: Buffer.from(SAMPLE_SET) }]));
  await page.goto("/");
  await page.getByRole("textbox", { name: "MSE package" }).fill(source);
  await page.getByRole("textbox", { name: "Import destination" }).fill(dest);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Steam Test", exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toBeVisible();
  expect(cardNames(dest)).toContain("Brass Owl");
});

test("filters the grid with search", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await createCard(setPath, { name: "Copper Bear", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("textbox", { name: "Search" }).fill("owl");
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Copper Bear/ })).toHaveCount(0);
});

test("edits the card fields", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("textbox", { name: "Mana cost", exact: true }).fill("{2}{G}");
  await page.getByRole("textbox", { name: "Type", exact: true }).fill("Creature — Sol");
  await expect(page.getByRole("option", { name: "Soldier", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "Soldier", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Type", exact: true })).toHaveValue("Creature — Soldier");
  await page.getByRole("textbox", { name: "Rules", exact: true }).fill("Reach");
  await page.getByRole("textbox", { name: "Flavor", exact: true }).fill("The elk keeps the path.");
  await page.getByRole("textbox", { name: "Power", exact: true }).fill("3");
  await page.getByRole("textbox", { name: "Toughness", exact: true }).fill("3");
  await page.getByRole("tab", { name: "Cards" }).click();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toContainText("3/3");
  await expect.poll(() => readCards(setPath)[0].toughness).toBe("3");
  const card = readCards(setPath).find((face) => face.name === "Brass Owl");
  expect(card?.manaCost).toBe("{2}{G}");
  expect(card?.type).toBe("Creature — Soldier");
  expect(card?.text).toBe("Reach");
  expect(card?.flavorText).toBe("The elk keeps the path.");
  expect(card?.power).toBe("3");
  expect(card?.toughness).toBe("3");
});

test("renders and edits a non-creature with type-specific fields", async ({ page }) => {
  const setPath = await initSet("Planeswalkers", "PLW");
  await createCard(setPath, { name: "The Wanderer", layout: "planeswalker", type: "Planeswalker" });
  await openSet(page, setPath, "Planeswalkers");
  await page.getByRole("row", { name: /The Wanderer/ }).click();
  await page.getByLabel("Starting loyalty").fill("5");
  const first = page.getByRole("group", { name: "Ability 1" });
  await first.getByLabel("Loyalty cost").fill("+1");
  await first.getByLabel("Ability text").fill("Draw a card.");
  await expect(page.getByRole("img", { name: "Rendered The Wanderer" })).toBeVisible();
  await expect(page.getByLabel("Power", { exact: true })).toHaveCount(0);
  await expect.poll(() => readCards(setPath)[0].text).toContain("+1: Draw a card.");
});

test("exports an mtgjson file", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export set" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText("Exported");
  const exported = (await status.innerText()).replace(/^Exported\s*/, "").trim();
  const body = readFileSync(exported, "utf8");
  expect(body).toContain("Brass Owl");
  expect(body).not.toContain("designNotes");
});

test("undoes and redoes a saved edit", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Copper Owl");
  await page.getByRole("tab", { name: "Cards" }).click();
  await expect(page.getByRole("row", { name: /Copper Owl/ })).toBeVisible();
  await page.getByRole("tab", { name: "Cards" }).focus();
  await page.keyboard.press("Control+Z");
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toBeVisible();
  await expect(page.getByRole("img", { name: "Rendered Brass Owl" })).toBeVisible();
  expect(cardNames(setPath)).toContain("Brass Owl");
  expect(cardNames(setPath)).not.toContain("Copper Owl");
  await page.keyboard.press("Control+Y");
  await expect(page.getByRole("row", { name: /Copper Owl/ })).toBeVisible();
  await expect(page.getByRole("img", { name: "Rendered Copper Owl" })).toBeVisible();
  await expect.poll(() => cardNames(setPath)).toEqual(["Copper Owl"]);
});

test("preserves the terminal shell and its output across pop-out and dock back", async ({ page }) => {
  const setPath = await initSet("Shell", "SHL");
  await openSet(page, setPath, "Shell");
  const terminal = page.getByRole("region", { name: "Terminal" });
  const shell = terminal.locator(".xterm-helper-textarea");
  const windows = process.platform === "win32";
  const set = windows ? "set BOGGLED_PANE_TEST=preserved-shell" : "export BOGGLED_PANE_TEST=preserved-shell";
  const get = windows ? "echo %BOGGLED_PANE_TEST%" : "echo $BOGGLED_PANE_TEST";
  await expect(terminal.locator(".xterm-rows")).not.toBeEmpty();
  await shell.focus();
  await page.keyboard.type(set);
  await page.keyboard.press("Enter");
  await expect(terminal.locator(".xterm-rows")).toContainText("preserved-shell");
  const opened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Terminal" }).click();
  const popup = await opened;
  const output = popup.locator(".xterm-rows");
  await expect(output).toContainText("preserved-shell");
  await popup.locator(".xterm-helper-textarea").focus();
  await popup.keyboard.type(get);
  await popup.keyboard.press("Enter");
  await expect.poll(async () => (await output.textContent() ?? "").split("preserved-shell").length).toBeGreaterThan(2);
  await popup.getByRole("button", { name: "Dock back Terminal" }).click();
  await expect(terminal.locator(".xterm-rows")).toContainText("preserved-shell");
});

test("selects a card from the detached list", async ({ page }) => {
  const set = await initSet("Cards window", "CLS");
  await createCard(set, { name: "Lantern Guard" });
  await openSet(page, set, "Cards window");
  const opened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card List" }).click();
  const popup = await opened;
  await popup.getByRole("row", { name: /Lantern Guard/ }).click();
  await expect(page.getByRole("img", { name: "Rendered Lantern Guard" })).toBeVisible();
});

test("edits emphasis with shortcuts and keeps exports plain", async ({ page }) => {
  const set = await initSet("Emphasis", "EMP");
  await createCard(set, { name: "Deep Current" });
  await openSet(page, set, "Emphasis");
  await page.getByRole("row", { name: /Deep Current/ }).click();
  const rules = page.getByRole("textbox", { name: "Rules", exact: true });
  await rules.fill("Deep Current");
  await rules.selectText();
  await rules.press("Control+i");
  await expect(rules).toHaveValue("<i>Deep Current</i>");
  await rules.press("Control+b");
  await expect(rules).toHaveValue("<i><b>Deep Current</b></i>");
  const flavor = page.getByRole("textbox", { name: "Flavor", exact: true });
  await flavor.fill("<b>Undertow</b>");
  await flavor.press("End");
  await flavor.press("Control+i");
  await flavor.pressSequentially(" rises.");
  await expect(flavor).toHaveValue("<b>Undertow</b><i> rises.</i>");
  await page.getByRole("tab", { name: "Cards" }).click();
  await expect.poll(() => readCards(set)[0]).toMatchObject({
    text: "Deep Current",
    flavorText: "Undertow rises.",
    boggled: { crucible: { textStyles: [
      { field: "text", text: "Deep Current", markup: "<i><b>Deep Current</b></i>" },
      { field: "flavorText", text: "Undertow rises.", markup: "<b>Undertow</b><i> rises.</i>" },
    ] } },
  });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export set" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText("Exported");
  const exported = (await status.innerText()).replace(/^Exported\s*/, "").trim();
  const [card] = JSON.parse(readFileSync(exported, "utf8")).cards;
  expect(card.text).toBe("Deep Current");
  expect(card.flavorText).toBe("Undertow rises.");
  expect(card.boggled).toBeUndefined();
  await page.reload();
  await openSet(page, set, "Emphasis");
  await page.getByRole("row", { name: /Deep Current/ }).click();
  await expect(rules).toHaveValue("<i><b>Deep Current</b></i>");
});

test("creates a token and updates its colors and preview", async ({ page }) => {
  const set = await initSet("Token Colors", "TKC");
  await openSet(page, set, "Token Colors");
  await page.getByRole("button", { name: "New card" }).click();
  await page.getByLabel("Layout").selectOption("token");
  await page.getByRole("button", { name: "Create card" }).click();
  const image = page.getByRole("img", { name: "Rendered New Token" });
  await expect(image).toBeVisible();
  const original = await image.getAttribute("src");
  const colors = page.getByRole("group", { name: "Token colors" });
  await colors.getByRole("checkbox", { name: "Blue" }).check();
  await colors.getByRole("checkbox", { name: "Red" }).check();
  const tokens = join(set, "tokens");
  const file = readdirSync(tokens).find((name) => name.endsWith(".json"))!;
  await expect.poll(() => JSON.parse(readFileSync(join(tokens, file), "utf8")))
    .toMatchObject({ layout: "token", type: "Token Creature", manaCost: "", colors: ["U", "R"] });
  await expect(image).not.toHaveAttribute("src", original!);
  await colors.getByRole("checkbox", { name: "Red" }).uncheck();
  await colors.getByRole("checkbox", { name: "Blue" }).uncheck();
  await expect.poll(() => JSON.parse(readFileSync(join(tokens, file), "utf8")).colors).toEqual([]);
});
