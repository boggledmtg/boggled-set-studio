import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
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
  session,
  tempDir,
  zipStore,
} from "./support";

test.beforeEach(async ({ page }) => {
  await installToken(page);
});

async function saveEditor(page: Page) {
  const save = page.getByRole("button", { name: "Save set", exact: true });
  const completed = page.waitForResponse((response) => response.url().endsWith("/api/workspace/save"));
  await save.click();
  expect((await completed).ok()).toBe(true);
  await expect(save).toBeDisabled();
}

async function openColumnFilter(page: Page, label: string) {
  await page.getByRole("region", { name: "Card List" }).getByRole("button", { name: `Filter ${label}`, exact: true }).click();
  return page.getByRole("textbox", { name: `Filter ${label}`, exact: true });
}

test("opens a set by typing its folder", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await openSet(page, setPath, "Lantern");
  await expect(page.locator(".toolbar")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save set", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cards", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Set", exact: true })).toBeVisible();
});

test("signals dirty state and saves with Control+S or discards when closing", async ({ page }) => {
  const set = await initSet("Manual save", "MAN");
  await createCard(set, { name: "Brass Owl", type: "Creature" });
  await openSet(page, set, "Manual save");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const save = page.getByRole("button", { name: "Save set", exact: true });
  const warning = page.getByRole("region", { name: "Terminal" }).getByText(/Agent writes to the same files/);
  await expect(save).toBeDisabled();
  await expect(warning).toHaveCount(0);
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Silver Owl");
  await expect(warning).toBeVisible();
  await expect(save).toBeEnabled();
  expect(cardNames(set)).toEqual(["Brass Owl"]);
  const completed = page.waitForResponse((response) => response.url().endsWith("/api/workspace/save"));
  await name.press("Control+s");
  expect((await completed).ok()).toBe(true);
  await expect(save).toBeDisabled();
  await expect(warning).toHaveCount(0);
  expect(cardNames(set)).toEqual(["Silver Owl"]);

  async function closeSet() {
    await page.getByRole("button", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Close set" }).click();
  }
  await name.fill("Discard this owl");
  await closeSet();
  const prompt = page.getByRole("alertdialog", { name: "Unsaved changes" });
  await prompt.getByRole("button", { name: "Cancel" }).click();
  await expect(name).toHaveValue("Discard this owl");
  await closeSet();
  await prompt.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("button", { name: "New Set", exact: true })).toBeVisible();
  expect(cardNames(set)).toEqual(["Silver Owl"]);
});

test("a direct disk write replaces the selected draft and clears the dirty signal", async ({ page }) => {
  const set = await initSet("External edits", "EXT");
  await createCard(set, { name: "Original", type: "Creature" });
  const [card] = readCards(set);
  await openSet(page, set, "External edits");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await page.getByRole("row", { name: /Original/ }).click();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  const staged = page.waitForResponse((response) =>
    response.url().endsWith(`/api/cards/${card.uuid}`) && response.request().method() === "PUT");
  await name.fill("Editor draft");
  expect((await staged).ok()).toBe(true);
  await expect(page.getByText(/Agent writes to the same files/)).toBeVisible();
  writeFileSync(join(set, "cards", `${card.uuid}.json`), JSON.stringify({ ...card, name: "Agent version" }));
  await expect(name).toHaveValue("Agent version");
  await expect(page.getByRole("button", { name: "Save set", exact: true })).toBeDisabled();
  await expect(page.getByText(/Agent writes to the same files/)).toHaveCount(0);
  await expect(page.getByRole("img", { name: "Rendered Agent version" })).toBeVisible();
});

test("saving from the switch-set prompt commits the original set first", async ({ page }) => {
  const original = await initSet("Original set", "SRC");
  const next = await initSet("Next set", "NXT");
  await createCard(original, { name: "Original name", type: "Creature" });
  await openSet(page, original, "Original set");
  await page.getByRole("row", { name: /Original name/ }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Saved on switch");
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Open set" }).click();
  const open = page.getByRole("dialog", { name: "Open set" });
  await open.getByRole("textbox", { name: "Set folder" }).fill(next);
  await open.getByRole("button", { name: "Open", exact: true }).click();
  const prompt = page.getByRole("alertdialog", { name: "Unsaved changes" });
  await prompt.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveTitle(/^Next set \(/);
  expect(cardNames(original)).toEqual(["Saved on switch"]);
});

test("reselects a recent preview without requesting its PNG again", async ({ page }) => {
  const set = await initSet("Recent previews", "PRE");
  await createCard(set, { name: "First owl", type: "Creature" });
  await createCard(set, { name: "Second owl", type: "Creature" });
  const first = readCards(set).find((card) => card.name === "First owl");
  await openSet(page, set, "Recent previews");
  for (const name of ["First owl", "Second owl"]) {
    await page.getByRole("row", { name: new RegExp(name) }).click();
    await expect(page.getByRole("img", { name: `Rendered ${name}` })).toBeVisible();
  }
  let pngRequests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith(`/api/cards/${first?.uuid}/picture`)) pngRequests++;
  });
  await page.getByRole("row", { name: /First owl/ }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("First owl");
  await expect(page.getByRole("img", { name: "Rendered First owl" })).toBeVisible();
  expect(pngRequests).toBe(0);
});

test("keeps the previous preview and workspace position while the next image loads", async ({ page }) => {
  const set = await initSet("Preview swap", "SWP");
  await createCard(set, { name: "First owl", type: "Creature" });
  await createCard(set, { name: "Second owl", type: "Creature" });
  const second = readCards(set).find((card) => card.name === "Second owl");
  await openSet(page, set, "Preview swap");
  await page.getByRole("row", { name: /First owl/ }).click();
  const preview = page.getByRole("region", { name: "Card Preview" });
  const firstImage = preview.getByRole("img", { name: "Rendered First owl" });
  await expect(firstImage).toBeVisible();
  const firstSource = await firstImage.getAttribute("src");
  const previewLayout = () => preview.locator(".pane-body").evaluate((body) => {
    const pane = body.getBoundingClientRect();
    const image = body.querySelector("img:not(.preview-pending)")!.getBoundingClientRect();
    return {
      center: (image.left + image.right) / 2 - pane.left,
      width: body.clientWidth,
      scrollWidth: body.scrollWidth,
      scrollLeft: body.scrollLeft,
      viewportWidth: document.documentElement.clientWidth,
      pageWidth: document.scrollingElement!.scrollWidth,
      pageHeight: document.scrollingElement!.scrollHeight,
      listLeft: document.querySelector(".pane-cards")!.getBoundingClientRect().left,
    };
  });
  const initialLayout = await previewLayout();

  let releaseResponse!: () => void;
  const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
  await page.route(`**/api/cards/${second?.uuid}/picture`, async (route) => {
    await responseGate;
    await route.continue();
  });
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    const gate = new Promise<void>((resolve) => {
      window.addEventListener("release-preview-decode", () => resolve(), { once: true });
    });
    HTMLImageElement.prototype.decode = function () {
      const result = decode.call(this);
      return this.classList.contains("preview-pending") ? result.then(() => gate) : result;
    };
  });
  const request = page.waitForRequest((entry) => entry.url().endsWith(`/api/cards/${second?.uuid}/picture`));
  try {
    await page.getByRole("row", { name: /Second owl/ }).click();
    await request;
    await expect(firstImage).toBeVisible();
    await expect(firstImage).toHaveAttribute("src", firstSource!);
    expect(await previewLayout()).toEqual(initialLayout);
    releaseResponse();
    await expect.poll(() => preview.locator("img.preview-pending").evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBeGreaterThan(0);
    await expect(firstImage).toBeVisible();
    await expect(firstImage).toHaveAttribute("src", firstSource!);
    expect(await previewLayout()).toEqual(initialLayout);
  } finally {
    releaseResponse();
    await page.evaluate(() => window.dispatchEvent(new Event("release-preview-decode")));
  }
  await expect(preview.getByRole("img", { name: "Rendered Second owl" })).toBeVisible();
  await expect(firstImage).toHaveCount(0);
  expect(await previewLayout()).toEqual(initialLayout);
});

test("preloads only a settled hover and shares the in-flight preview with a click", async ({ page }) => {
  const set = await initSet("Hover previews", "HOV");
  await createCard(set, { name: "First owl", type: "Creature" });
  await createCard(set, { name: "Passing owl", type: "Creature" });
  await createCard(set, { name: "Hovered owl", type: "Creature" });
  const hovered = readCards(set).find((card) => card.name === "Hovered owl");
  await openSet(page, set, "Hover previews");
  const passing = (await page.getByRole("cell", { name: "Passing owl", exact: true }).boundingBox())!;
  const target = (await page.getByRole("cell", { name: "Hovered owl", exact: true }).boundingBox())!;
  const requests: string[] = [];
  let releasePicture!: () => void;
  const gate = new Promise<void>((resolve) => { releasePicture = resolve; });
  await page.route("**/api/cards/*/picture", async (route) => {
    requests.push(route.request().url());
    await gate;
    await route.continue();
  });

  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 200);
  try {
    await page.mouse.move(passing.x + 20, passing.y + 8);
    await page.clock.runFor(100);
    await page.mouse.move(passing.x + 30, passing.y + 8);
    await page.clock.runFor(100);
    expect(requests).toEqual([]);
    await page.mouse.move(target.x + 20, target.y + 8);
    await page.clock.runFor(150);
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toContain(`/api/cards/${hovered?.uuid}/picture`);
    await expect(page.getByRole("row", { name: /Hovered owl/ })).not.toHaveAttribute("aria-selected", "true");

    await page.clock.resume();
    await page.mouse.click(target.x + 20, target.y + 8);
    await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Hovered owl");
  } finally {
    releasePicture();
  }
  await expect(page.getByRole("img", { name: "Rendered Hovered owl" })).toBeVisible();
  expect(requests).toHaveLength(1);
});

test("preloads previews from a detached card list", async ({ page }) => {
  const set = await initSet("Detached hover", "DTH");
  await createCard(set, { name: "An owl", type: "Creature" });
  await createCard(set, { name: "Detached owl", type: "Creature" });
  await openSet(page, set, "Detached hover");
  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card List" }).click();
  const detached = await popup;
  const request = page.waitForRequest((entry) => entry.method() === "GET" && entry.url().endsWith("/picture"));
  await detached.getByRole("cell", { name: "Detached owl", exact: true }).hover();
  await request;
  await expect(detached.getByRole("row", { name: /Detached owl/ })).not.toHaveAttribute("aria-selected", "true");
});

test("highlights hovered card rows without changing the selected highlight", async ({ page }) => {
  const set = await initSet("Row highlights", "ROW");
  await createCard(set, { name: "First owl", type: "Creature" });
  await createCard(set, { name: "Second owl", type: "Creature" });
  await openSet(page, set, "Row highlights");
  const first = page.getByRole("row", { name: /First owl/ });
  const second = page.getByRole("row", { name: /Second owl/ });
  await first.click();
  await expect(first).toHaveAttribute("aria-selected", "true");
  const darkMode = page.getByRole("button", { name: "Dark mode" });

  for (const { dark, hover, selected } of [
    { dark: false, hover: "rgb(241, 241, 241)", selected: "rgb(221, 221, 221)" },
    { dark: true, hover: "rgb(45, 45, 45)", selected: "rgb(66, 66, 66)" },
  ]) {
    if (dark) await darkMode.click();
    await second.hover();
    await expect(second).toHaveCSS("background-color", hover);
    await expect(first).toHaveCSS("background-color", selected);
    await first.hover();
    await expect(first).toHaveCSS("background-color", selected);
    await expect(second).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
});

test("uses the clicked column for type-ahead and keeps it active during keyboard navigation", async ({ page }) => {
  const set = await initSet("Keyboard grid", "KEY");
  await createCard(set, { name: "Crimson Plot", type: "Conspiracy", number: "1" });
  await createCard(set, { name: "Green Guard", type: "Creature", number: "2" });
  await createCard(set, { name: "Spellbound", type: "Enchantment", number: "3" });
  await openSet(page, set, "Keyboard grid");
  const grid = page.getByRole("region", { name: "Card List" });
  const active = grid.locator("td[data-active-cell]");
  const enchantment = grid.getByRole("cell", { name: "Enchantment", exact: true });
  await expect(enchantment).not.toHaveAttribute("title");
  await enchantment.click();
  await expect(active).toHaveText("Enchantment");
  await expect(active).toHaveCSS("box-shadow", "rgb(150, 150, 150) 0px 0px 0px 1px inset");

  await page.keyboard.press("ArrowUp");
  await expect(active).toHaveText("Creature");
  await expect(active).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveText("Enchantment");
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveText("Enchantment");

  await page.clock.install();
  await page.keyboard.type("C");
  await expect(active).toHaveText("Conspiracy");
  await page.keyboard.type("r");
  await expect(active).toHaveText("Creature");
  await page.clock.fastForward(900);
  await page.keyboard.type("e");
  await expect(active).toHaveText("Enchantment");

  const sort = grid.getByRole("button", { name: "Sort by Name" });
  await sort.click();
  await sort.click();
  await enchantment.click();
  await page.keyboard.type("c");
  await expect(active).toHaveText("Creature");

  const filter = await openColumnFilter(page, "Name");
  await filter.fill("Green");
  await filter.press("ArrowDown");
  await expect(filter).toBeFocused();
  await expect(grid.locator("tbody tr")).toHaveCount(1);
});

test("scrolls arrow-key selections into view below the sticky Card List header", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 420 });
  const set = await initSet("Grid scrolling", "SCR");
  for (let number = 1; number <= 18; number++) {
    const uuid = `scroll-${number}`;
    writeFileSync(join(set, "cards", `${uuid}.json`), JSON.stringify({
      uuid, name: `Card ${number}`, number: String(number), layout: "normal", type: "Creature",
    }));
  }
  await openSet(page, set, "Grid scrolling");
  const grid = page.getByRole("region", { name: "Card List" });
  const active = grid.locator("td[data-active-cell]");
  const scroller = grid.locator(".card-list-scroll");
  await grid.getByRole("cell", { name: "Card 1", exact: true }).click();
  await expect(active).toHaveText("Card 1");
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);

  for (let step = 1; step < 18; step++) await page.keyboard.press("ArrowDown");
  await expect(active).toHaveText("Card 18");
  await expect(active).toBeFocused();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await active.evaluate((cell) => {
    const scroll = cell.closest(".card-list-scroll")!;
    return cell.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top + scroll.clientHeight + 1;
  })).toBe(true);
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveText("Card 18");

  for (let step = 1; step < 18; step++) await page.keyboard.press("ArrowUp");
  await expect(active).toHaveText("Card 1");
  await expect(active).toBeFocused();
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await active.evaluate((cell) =>
    cell.getBoundingClientRect().top >= cell.closest("table")!.tHead!.getBoundingClientRect().bottom - 1)).toBe(true);
});

test("uses MPlantin in the editor and shares the selected theme with detached panes", async ({ page }) => {
  const set = await initSet("Appearance", "APP");
  await openSet(page, set, "Appearance");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const theme = page.getByRole("button", { name: "Dark mode" });
  const terminal = page.getByRole("region", { name: "Terminal" });
  await expect(theme).toHaveAttribute("aria-pressed", "false");
  await expect(theme).toHaveCSS("font-family", "MPlantin, serif");
  await expect(page.getByRole("button", { name: "Cards", exact: true })).toHaveCSS("font-family", "MPlantin, serif");
  await expect(theme).toHaveCSS("width", "28px");
  await expect(theme).toHaveCSS("height", "28px");
  await expect(theme).toHaveCSS("border-radius", "50%");
  await expect(theme).toHaveText("");
  const icon = theme.locator("img");
  await expect(icon).toHaveAttribute("src", "/theme-day.png");
  await expect(icon).toHaveJSProperty("naturalWidth", 512);
  await expect(terminal.locator(".xterm-rows")).toHaveCSS("font-family", "Consolas, ui-monospace, monospace");
  expect(await page.evaluate(async () => {
    const faces = await Promise.all([
      document.fonts.load("13px MPlantin"),
      document.fonts.load("italic 13px MPlantin"),
    ]);
    return {
      loaded: faces.map((matches) => matches.map((face) => face.status)),
      families: [...new Set(Array.from(document.fonts, (face) => face.family))],
    };
  })).toEqual({ loaded: [["loaded"], ["loaded"]], families: ["MPlantin"] });

  const popup = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card Fields" }).click();
  const detached = await popup;
  const fields = detached.getByRole("region", { name: "Card Fields" });
  await expect(fields).toHaveCSS("font-family", "MPlantin, serif");
  await expect(fields).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await theme.click();
  await expect(theme).toHaveAttribute("aria-pressed", "true");
  await expect(icon).toHaveAttribute("src", "/theme-night.png");
  await expect(icon).toHaveJSProperty("naturalWidth", 512);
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
  await saveEditor(page);
  await expect.poll(() => cardNames(set)).toEqual(["Lantern Captain"]);
});

test("saving only notes preserves the render inputs and cached PNG of an older card", async ({ page }) => {
  const set = await initSet("Older card", "OLD");
  await createCard(set, { name: "Plain Owl", type: "Creature" });
  const [card] = readCards(set);
  const file = join(set, "cards", `${card.uuid}.json`);
  const stamp = join(set, ".boggled", "render-cache", `${card.uuid}.json`);
  const png = join(set, "renders", `${card.uuid}.png`);
  delete card.rarity;
  card.type = "Creature - Bird";
  writeFileSync(file, JSON.stringify(card));
  await openSet(page, set, "Older card");
  await page.getByRole("row", { name: /Plain Owl/ }).click();
  await expect(page.getByRole("img", { name: "Rendered Plain Owl" })).toBeVisible();
  const originalStamp = readFileSync(stamp, "utf8");
  const originalPng = readFileSync(png);

  const saved = page.waitForResponse((response) =>
    response.url().endsWith(`/api/cards/${card.uuid}`) && response.request().method() === "PUT");
  await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Art direction for reviewers");
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toEqual({ boggled: { designNotes: "Art direction for reviewers" } });
  expect(readFileSync(stamp, "utf8")).toBe(originalStamp);
  expect(readFileSync(png)).toEqual(originalPng);
  expect(readCards(set)[0].boggled).not.toMatchObject({ designNotes: "Art direction for reviewers" });
  await saveEditor(page);
  const edited = JSON.parse(readFileSync(file, "utf8"));
  expect(edited).not.toHaveProperty("rarity");
  expect(edited.type).toBe(card.type);
  expect(edited.boggled.designNotes).toBe("Art direction for reviewers");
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
  await page.getByRole("button", { name: "Add Card", exact: true }).click();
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
  expect(readCards(set)).toHaveLength(0);
  await saveEditor(page);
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
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await expect(page.getByRole("row", { name: /Copper Owl/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toHaveCount(0);
  const preview = page.getByRole("img", { name: "Rendered Copper Owl" });
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(cardNames(setPath)).toEqual(["Brass Owl"]);
  await saveEditor(page);
  await expect.poll(() => cardNames(setPath)).toEqual(["Copper Owl"]);
});

test("creates a creature", async ({ page }) => {
  const setPath = await initSet("Empty", "EMP");
  await openSet(page, setPath, "Empty");
  await page.getByRole("button", { name: "Add Card", exact: true }).click();
  await page.getByRole("button", { name: "Create card" }).click();
  await expect(page.getByRole("row", { name: /New Creature/ })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("New Creature");
  expect(cardNames(setPath)).toHaveLength(0);
  await saveEditor(page);
  expect(cardNames(setPath)).toContain("New Creature");
});

test("deletes a card", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("button", { name: "Remove Card(s)", exact: true }).click();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toHaveCount(0);
  expect(cardNames(setPath)).toContain("Brass Owl");
  await saveEditor(page);
  expect(cardNames(setPath)).not.toContain("Brass Owl");
});

test("sets an illustration from a path", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  const art = join(tempDir(), "owl.png");
  writeFileSync(art, TINY_PNG);
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  const fields = page.getByRole("region", { name: "Card Fields" });
  await expect(page.locator(".toolbar")).toHaveCount(0);
  await expect(fields.getByRole("button", { name: "Set illustration" })).toBeEnabled();
  await fields.getByRole("button", { name: "Set illustration" }).click();
  await page.getByRole("textbox", { name: "Illustration" }).fill(art);
  await page.getByRole("button", { name: "Use illustration" }).click();
  await expect(page.getByText("Illustration set", { exact: true })).toBeVisible();
  expect(readCards(setPath)[0].boggled).not.toHaveProperty("artFile");
  await saveEditor(page);
  const card = readCards(setPath).find((face) => face.name === "Brass Owl");
  const artFile = (card?.boggled as { artFile?: string } | undefined)?.artFile ?? "";
  expect(artFile).toMatch(/^art\/.+\.png$/);
  expect(readFileSync(join(setPath, ...artFile.split("/")))).toEqual(TINY_PNG);
});

test("edits the set name and design brief", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await openSet(page, setPath, "Lantern");
  await page.getByRole("button", { name: "Set", exact: true }).click();
  await page.getByRole("textbox", { name: "Design brief" }).fill("Lights in the gear");
  await page.getByRole("textbox", { name: "Set name" }).fill("Lanterns");
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await expect(page).toHaveTitle(/^Lanterns \(/);
  expect(JSON.parse(readFileSync(join(setPath, "set.json"), "utf8")).name).toBe("Lantern");
  await saveEditor(page);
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
  writeFileSync(source, zipStore([{ name: "set", data: Buffer.from(SAMPLE_SET) }]));
  await page.goto("/");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Import set" });
  await picker.getByRole("textbox", { name: "File or folder path" }).fill(dir);
  await picker.getByRole("button", { name: "Go to folder" }).click();
  await picker.getByRole("treeitem", { name: "sample.mse-set", exact: true }).click();
  await picker.getByRole("button", { name: "Open", exact: true }).click();
  await expect(page).toHaveTitle(/^Steam Test \(/);
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toBeVisible();
  const { sets } = await api("/api/sets/recent") as { sets: { path: string; name: string }[] };
  expect(sets[0].name).toBe("Steam Test");
  const setPath = sets[0].path;
  expect(dirname(setPath)).toBe(join(session().home, "sets"));
  expect(cardNames(setPath)).toContain("Brass Owl");
});

test("defaults to alphabetical order, supports numeric sorting, and combines column filters", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature", manaCost: "{10}", number: "2" });
  await createCard(setPath, { name: "Copper Bear", type: "Creature", manaCost: "{2}", number: "1" });
  await openSet(page, setPath, "Lantern");
  const grid = page.getByRole("region", { name: "Card List" });
  const names = grid.locator("tbody td:first-child");
  await expect(names).toHaveText(["Brass Owl", "Copper Bear"]);
  const sort = grid.getByRole("button", { name: "Sort by Mana Value" });
  await sort.click();
  await expect(names).toHaveText(["Copper Bear", "Brass Owl"]);
  await expect(sort.locator("xpath=ancestor::th")).toHaveAttribute("aria-sort", "ascending");
  await sort.click();
  await expect(names).toHaveText(["Brass Owl", "Copper Bear"]);
  await expect(sort.locator("xpath=ancestor::th")).toHaveAttribute("aria-sort", "descending");
  await sort.click();
  await expect(sort.locator("xpath=ancestor::th")).not.toHaveAttribute("aria-sort");
  await expect(names).toHaveText(["Brass Owl", "Copper Bear"]);
  await expect(page.getByRole("textbox", { name: /^search(?: cards)?$/i })).toHaveCount(0);

  const name = await openColumnFilter(page, "Name");
  await name.fill("OWL");
  await name.press("Enter");
  await expect(names).toHaveText(["Brass Owl"]);
  const type = await openColumnFilter(page, "Type");
  await type.fill("artifact");
  await expect(grid.getByText("No matching cards")).toBeVisible();
  await type.fill("creature");
  await expect(names).toHaveText(["Brass Owl"]);
});

test("combines header filters with three ordered sorts and compacts priorities as columns are removed", async ({ page }) => {
  const set = await initSet("Sort priorities", "SRT");
  for (const [name, manaCost, rarity] of [
    ["Aster", "{3}", "common"], ["Zebra", "{1}", "uncommon"], ["Birch", "{1}", "common"],
    ["Cedar", "{1}", "common"], ["Dune", "{3}", "mythic"],
  ]) await createCard(set, { name, manaCost, rarity, type: "Creature" });
  await openSet(page, set, "Sort priorities");
  const grid = page.getByRole("region", { name: "Card List" });
  const names = grid.locator("tbody td:first-child");
  const sort = (label: string) => grid.getByRole("button", { name: `Sort by ${label}`, exact: true });
  const badge = (label: string) => sort(label).locator(".column-badge");
  const clear = grid.getByRole("button", { name: "Clear Name filter" });
  await expect(names).toHaveText(["Aster", "Birch", "Cedar", "Dune", "Zebra"]);
  await expect(grid.locator("thead input")).toHaveCount(0);
  await expect(grid.locator(".column-badge")).toHaveCount(0);
  await expect(sort("Mana Value")).toHaveAttribute("aria-description", "Unsorted");

  await sort("Mana Value").click();
  await expect(names).toHaveText(["Zebra", "Birch", "Cedar", "Aster", "Dune"]);
  await sort("Rarity").click();
  await sort("Name").click();
  await sort("Name").click();
  await expect(names).toHaveText(["Cedar", "Birch", "Zebra", "Aster", "Dune"]);
  await expect(badge("Mana Value")).toHaveText("1");
  await expect(badge("Rarity")).toHaveText("2");
  await expect(badge("Name")).toHaveText("3");
  await expect(sort("Name")).toHaveAttribute("aria-description", "descending, priority 3");

  const filter = await openColumnFilter(page, "Name");
  await expect(filter).toBeFocused();
  await filter.fill("A");
  await expect(names).toHaveText(["Cedar", "Zebra", "Aster"]);
  await filter.press("Escape");
  await expect(filter).toHaveCount(0);
  await expect(grid.getByRole("button", { name: "Filter Name", exact: true })).toBeFocused();
  await expect(clear).toBeVisible();
  await sort("Rarity").click();
  await expect(badge("Rarity")).toHaveText("2");
  await sort("Rarity").click();
  await expect(badge("Rarity")).toHaveCount(0);
  await expect(badge("Name")).toHaveText("2");
  await expect(names).toHaveText(["Zebra", "Cedar", "Aster"]);
  await clear.click();
  await expect(clear).toHaveCount(0);
  await expect(names).toHaveText(["Zebra", "Cedar", "Birch", "Dune", "Aster"]);

  await (await openColumnFilter(page, "Name")).fill("A");
  await grid.getByRole("button", { name: "Reorder Mana Value column" }).click({ button: "right" });
  const picker = page.getByRole("dialog", { name: "Card list columns" });
  await picker.getByRole("checkbox", { name: "Name", exact: true }).uncheck();
  await picker.getByRole("button", { name: "OK" }).click();
  await expect(grid.locator("tbody tr")).toHaveCount(5);
  await expect(badge("Mana Value")).toHaveText("1");
  await grid.getByRole("button", { name: "Reorder Mana Value column" }).click({ button: "right" });
  await picker.getByRole("checkbox", { name: "Name", exact: true }).check();
  await picker.getByRole("button", { name: "OK" }).click();
  await expect(sort("Name")).toHaveAttribute("aria-description", "Unsorted");
  await expect(await openColumnFilter(page, "Name")).toHaveValue("");
});

test("chooses default, optional, and nested card columns from a stable scrolling picker", async ({ page }) => {
  const setPath = await initSet("Catalogue", "CAT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature", artist: "Ada Moss" });
  const [card] = readCards(setPath);
  const file = join(setPath, "cards", `${card.uuid}.json`);
  const document = {
    ...card,
    boggled: { ...(card.boggled as object), reviews: [{ reviewer: "Morgan" }, { reviewer: "Ari" }] },
  };
  writeFileSync(file, JSON.stringify(document));
  const basic = await api("/api/cards", { set: setPath });
  expect((basic.cards as Record<string, unknown>[])[0]).not.toHaveProperty("document");
  const expanded = await api("/api/cards?include=document", { set: setPath });
  expect((expanded.cards as Record<string, unknown>[])[0].document).toEqual(document);
  await openSet(page, setPath, "Catalogue");
  const grid = page.getByRole("region", { name: "Card List" });
  const headers = grid.locator(".column-label");
  const defaults = ["Name", "Cost", "Mana Value", "Type", "P/T", "Rarity", "Number", "Color"];
  await expect(headers).toHaveText(defaults);
  await grid.getByRole("button", { name: "Reorder Name column" }).click({ button: "right" });
  const dialog = page.getByRole("dialog", { name: "Card list columns" });
  const options = dialog.locator(".column-options");
  const labels = options.locator("label span");
  await expect(dialog).toBeVisible();
  expect(await options.evaluate((list) => list.scrollHeight > list.clientHeight)).toBe(true);
  const initialOrder = await labels.allTextContents();
  expect(initialOrder.slice(0, 8)).toEqual(defaults);
  await expect(dialog.getByRole("checkbox", { name: "Identifiers › Scryfall ID", exact: true })).toHaveCount(1);
  const cost = dialog.getByRole("checkbox", { name: "Cost", exact: true });
  await cost.uncheck();
  await expect(cost.locator("..")).toHaveClass("default-column");
  await dialog.getByRole("checkbox", { name: "Artist", exact: true }).check();
  const reviews = "Boggled › Reviews[] › Reviewer";
  await dialog.getByRole("checkbox", { name: reviews, exact: true }).check();
  expect(await labels.allTextContents()).toEqual(initialOrder);
  await dialog.getByRole("button", { name: "OK" }).click();
  const columns = [...defaults.filter((item) => item !== "Cost"), "Artist", reviews];
  await expect(headers).toHaveText(columns);
  await expect(grid.getByRole("cell", { name: "Ada Moss", exact: true })).toHaveCount(1);
  await expect(grid.getByRole("cell", { name: "Morgan, Ari", exact: true })).toHaveCount(1);
  const filter = await openColumnFilter(page, reviews);
  await filter.fill("morgan");
  await expect(grid.locator("tbody tr")).toHaveCount(1);
  document.boggled.reviews = [{ reviewer: "Lin" }];
  writeFileSync(file, JSON.stringify(document));
  await expect(grid.getByText("No matching cards")).toBeVisible();
  await filter.fill("lin");
  await expect(grid.getByRole("cell", { name: "Lin", exact: true })).toHaveCount(1);

  await grid.getByRole("button", { name: "Reorder Name column" }).click({ button: "right" });
  const reopened = await labels.allTextContents();
  expect(reopened.slice(0, columns.length)).toEqual(columns);
  expect(reopened.indexOf("Cost")).toBeGreaterThan(reopened.indexOf("Converted Mana Cost"));
  expect(reopened.indexOf("Cost")).toBeLessThan(reopened.indexOf("Defense"));
  await expect(cost).not.toBeChecked();
  await expect(cost.locator("..")).toHaveClass("default-column");
  await cost.check();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(headers).toHaveText(columns);
});

test("opens the column picker from the empty list", async ({ page }) => {
  const setPath = await initSet("Empty columns", "ECL");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Empty columns");
  const grid = page.getByRole("region", { name: "Card List" });
  await grid.getByRole("button", { name: "Reorder Name column" }).click({ button: "right" });
  const dialog = page.getByRole("dialog", { name: "Card list columns" });
  const checked = dialog.getByRole("checkbox", { checked: true });
  for (let guard = 0; await checked.count() > 0 && guard < 40; guard += 1) await checked.first().uncheck();
  expect(await checked.count()).toBe(0);
  await dialog.getByRole("button", { name: "OK" }).click();
  const empty = grid.getByText("No columns visible");
  await expect(empty).toBeVisible();
  await empty.click({ button: "right" });
  await expect(dialog).toBeVisible();
});

test("drags and resizes columns and keeps detached grid changes on dock back", async ({ page }) => {
  const setPath = await initSet("Column layout", "CLM");
  await createCard(setPath, { name: "Brass Owl", type: "Creature", manaCost: "{U}" });
  await createCard(setPath, { name: "Copper Bear", type: "Creature", manaCost: "{G}" });
  await openSet(page, setPath, "Column layout");
  const grid = page.getByRole("region", { name: "Card List" });
  await expect(grid.getByRole("button", { name: "Columns…" })).toHaveCount(0);
  const headers = grid.locator(".column-label");
  const name = grid.getByRole("button", { name: "Reorder Name column" });
  const cost = grid.getByRole("button", { name: "Reorder Cost column" });
  await grid.locator("tbody td").first().click({ button: "right" });
  await expect(page.getByRole("dialog", { name: "Card list columns" })).toHaveCount(0);
  const from = (await name.boundingBox())!;
  const to = (await cost.boundingBox())!;
  const nameHeader = name.locator("xpath=ancestor::th");
  const costHeader = cost.locator("xpath=ancestor::th");
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 3, from.y + from.height / 2);
  await page.mouse.up();
  await expect(headers.nth(0)).toHaveText("Name");
  await expect.poll(() => nameHeader.evaluate((cell) => cell.style.transform)).toBe("");

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 16, from.y + from.height / 2, { steps: 4 });
  await expect.poll(() => nameHeader.evaluate((cell) => getComputedStyle(cell).transform)).not.toBe("none");
  await expect.poll(() => costHeader.evaluate((cell) => cell.style.transform)).toBe("");
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await expect.poll(() => costHeader.evaluate((cell) => getComputedStyle(cell).transitionProperty)).toContain("transform");
  await expect.poll(() => costHeader.evaluate((cell) => cell.style.transform)).not.toBe("");
  await expect.poll(() => grid.locator("tbody td").nth(1).evaluate((cell) => getComputedStyle(cell).transform)).not.toBe("none");
  await page.mouse.up();
  await expect(headers.nth(0)).toHaveText("Cost");
  await expect(headers.nth(1)).toHaveText("Name");
  await expect.poll(() => nameHeader.evaluate((cell) => cell.style.transform)).toBe("");
  await expect(nameHeader).not.toHaveAttribute("aria-sort");

  const resize = grid.getByRole("separator", { name: "Resize Cost" });
  const width = (await costHeader.boundingBox())!.width;
  const border = (await resize.boundingBox())!;
  await page.mouse.move(border.x + border.width / 2, border.y + border.height / 2);
  await page.mouse.down();
  await page.mouse.move(border.x + border.width / 2 + 38, border.y + border.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await costHeader.boundingBox())!.width).toBeCloseTo(width + 38, 0);

  const popup = page.waitForEvent("popup");
  await grid.getByRole("button", { name: "Pop out Card List" }).click();
  const detached = await popup;
  await expect(detached.locator(".column-label").first()).toHaveText("Cost");
  await expect(detached.getByRole("separator", { name: "Resize Cost" })).toHaveAttribute("aria-valuenow", String(width + 38));
  const filter = await openColumnFilter(detached, "Name");
  await filter.fill("owl");
  await filter.press("Enter");
  await detached.getByRole("button", { name: "Sort by Name" }).click();
  await expect(detached.locator("tbody tr")).toHaveCount(1);
  await detached.getByRole("button", { name: "Dock back Card List" }).click();
  await expect(await openColumnFilter(page, "Name")).toHaveValue("owl");
  await expect(grid.getByRole("button", { name: "Sort by Name" }).locator(".column-badge")).toHaveText("1");
  await expect(grid.locator("tbody tr")).toHaveCount(1);
});

test("edits the card fields", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("textbox", { name: "Mana cost", exact: true }).fill("{2}{G}");
  await page.getByRole("textbox", { name: "Type", exact: true }).fill("Creature — Sol");
  const soldier = page.getByRole("option", { name: "Soldier", exact: true });
  const rules = page.getByRole("textbox", { name: "Rules", exact: true });
  // Move focus before the suggestion's deferred caret update runs.
  await soldier.evaluate((option) => {
    option.addEventListener("mousedown", () => {
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rules"]')?.focus());
    }, { once: true });
  });
  await soldier.click();
  await expect(page.getByRole("textbox", { name: "Type", exact: true })).toHaveValue("Creature — Soldier");
  await expect(rules).toBeFocused();
  await rules.fill("Reach");
  await page.getByRole("textbox", { name: "Flavor", exact: true }).fill("The elk keeps the path.");
  await page.getByRole("textbox", { name: "Power", exact: true }).fill("3");
  await page.getByRole("textbox", { name: "Toughness", exact: true }).fill("3");
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toContainText("3/3");
  await saveEditor(page);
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
  await saveEditor(page);
  await expect.poll(() => readCards(setPath)[0].text).toContain("+1: Draw a card.");
});

test("exports an mtgjson file", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export MTGJSON" }).click();
  await page.getByRole("button", { name: "Export set" }).click();
  const status = page.getByRole("status");
  await expect(status).toContainText("Exported");
  const exported = (await status.innerText()).replace(/^Exported\s*/, "").trim();
  const body = readFileSync(exported, "utf8");
  expect(body).toContain("Brass Owl");
  expect(body).not.toContain("designNotes");
});

test("undoes and redoes an editor edit before saving", async ({ page }) => {
  const setPath = await initSet("Lantern", "LNT");
  await createCard(setPath, { name: "Brass Owl", type: "Creature" });
  await openSet(page, setPath, "Lantern");
  await page.getByRole("row", { name: /Brass Owl/ }).click();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("Copper Owl");
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await expect(page.getByRole("row", { name: /Copper Owl/ })).toBeVisible();
  await page.getByRole("button", { name: "Cards", exact: true }).focus();
  await page.keyboard.press("Control+Z");
  await expect(page.getByRole("row", { name: /Brass Owl/ })).toBeVisible();
  await expect(page.getByRole("img", { name: "Rendered Brass Owl" })).toBeVisible();
  expect(cardNames(setPath)).toContain("Brass Owl");
  expect(cardNames(setPath)).not.toContain("Copper Owl");
  await page.keyboard.press("Control+Y");
  await expect(page.getByRole("row", { name: /Copper Owl/ })).toBeVisible();
  await expect(page.getByRole("img", { name: "Rendered Copper Owl" })).toBeVisible();
  expect(cardNames(setPath)).toEqual(["Brass Owl"]);
  await saveEditor(page);
  await expect.poll(() => cardNames(setPath)).toEqual(["Copper Owl"]);
});

test("preserves the terminal shell and its output across pop-out and dock back", async ({ page }) => {
  const setPath = await initSet("Shell", "SHL");
  await openSet(page, setPath, "Shell");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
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
  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await saveEditor(page);
  await expect.poll(() => readCards(set)[0]).toMatchObject({
    text: "Deep Current",
    flavorText: "Undertow rises.",
    boggled: { crucible: { textStyles: [
      { field: "text", text: "Deep Current", markup: "<i><b>Deep Current</b></i>" },
      { field: "flavorText", text: "Undertow rises.", markup: "<b>Undertow</b><i> rises.</i>" },
    ] } },
  });
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export MTGJSON" }).click();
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
  await page.getByRole("button", { name: "Add Card", exact: true }).click();
  await page.getByLabel("Layout").selectOption("token");
  await page.getByRole("button", { name: "Create card" }).click();
  const image = page.getByRole("img", { name: "Rendered New Token" });
  await expect(image).toBeVisible();
  const original = await image.getAttribute("src");
  const colors = page.getByRole("group", { name: "Token colors" });
  await colors.getByRole("checkbox", { name: "Blue" }).check();
  await colors.getByRole("checkbox", { name: "Red" }).check();
  await saveEditor(page);
  const tokens = join(set, "tokens");
  const file = readdirSync(tokens).find((name) => name.endsWith(".json"))!;
  await expect.poll(() => JSON.parse(readFileSync(join(tokens, file), "utf8")))
    .toMatchObject({ layout: "token", type: "Token Creature", manaCost: "", colors: ["U", "R"] });
  await expect(image).not.toHaveAttribute("src", original!);
  await colors.getByRole("checkbox", { name: "Red" }).uncheck();
  await colors.getByRole("checkbox", { name: "Blue" }).uncheck();
  await saveEditor(page);
  await expect.poll(() => JSON.parse(readFileSync(join(tokens, file), "utf8")).colors).toEqual([]);
});

test("places the set title, save button, and window controls", async ({ page }) => {
  const set = await initSet("My Set Name", "SET");
  await page.goto("/?shell=1");
  await expect(page).toHaveTitle("Boggled Set Studio");
  await expect(page.locator(".titlebar strong")).toHaveText("Boggled Set Studio");
  await openSet(page, set, "My Set Name", "/?shell=1");
  await expect(page).toHaveTitle("My Set Name (SET)");
  const titlebar = page.locator(".titlebar");
  const title = titlebar.locator("strong");
  await expect(title).toHaveText("Boggled Set Studio - My Set Name (SET)");
  await expect(title).toHaveCSS("font-family", "MPlantin, serif");
  const icon = (await titlebar.locator("img").boundingBox())!;
  const titleBox = (await title.boundingBox())!;
  const minimize = titlebar.getByRole("button", { name: "Minimize", exact: true });
  const maximize = titlebar.getByRole("button", { name: "Maximize", exact: true });
  const close = titlebar.getByRole("button", { name: "Close", exact: true });
  const minimizeBox = (await minimize.boundingBox())!;
  const closeBox = (await close.boundingBox())!;
  expect(icon.x).toBeLessThan(titleBox.x);
  expect(titleBox.x + titleBox.width).toBeLessThan(minimizeBox.x);
  expect(minimizeBox.x).toBeLessThan((await maximize.boundingBox())!.x);
  expect((await maximize.boundingBox())!.x).toBeLessThan(closeBox.x);
  for (const control of [minimize, maximize, close]) {
    expect((await control.textContent())?.trim()).toBe("");
    const box = (await control.boundingBox())!;
    expect(box.width).toBeGreaterThan(box.height);
    expect(box.width).toBeGreaterThanOrEqual(40);
  }
  await expect(page.locator(".toolbar")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "My Set Name", exact: true })).toHaveCount(0);
  const save = page.getByRole("button", { name: "Save set", exact: true });
  const theme = page.getByRole("button", { name: "Dark mode", exact: true });
  const divider = page.locator(".menu-divider");
  const saveBox = (await save.boundingBox())!;
  const dividerBox = (await divider.boundingBox())!;
  const themeBox = (await theme.boundingBox())!;
  expect(saveBox.x + saveBox.width).toBeLessThanOrEqual(dividerBox.x);
  expect(dividerBox.x + dividerBox.width).toBeLessThanOrEqual(themeBox.x);
  expect(dividerBox.height).toBeGreaterThan(dividerBox.width);
  const file = page.getByRole("button", { name: "File", exact: true });
  expect((await file.boundingBox())!.x).toBeLessThan(saveBox.x);
});
