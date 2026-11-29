import { expect, test, type Page } from "@playwright/test";
import { nextRowSelection } from "../src/row-selection";
import { api, cardNames, createCard, initSet, installToken, openSet, readCards } from "./support";

test("computes standard row selection", () => {
  const rows = ["a", "b", "c", "d", "e"];
  expect(nextRowSelection(rows, ["b", "c"], "b", "c", "d", { shift: false, toggle: false }))
    .toEqual({ ids: ["d"], anchor: "d", active: "d" });
  expect(nextRowSelection(rows, ["a"], "a", "a", "c", { shift: false, toggle: true }))
    .toEqual({ ids: ["a", "c"], anchor: "c", active: "c" });
  expect(nextRowSelection(rows, ["a", "c", "e"], "e", "e", "c", { shift: false, toggle: true }))
    .toEqual({ ids: ["a", "e"], anchor: "c", active: "e" });
  expect(nextRowSelection(rows, ["a", "c"], "a", "c", "c", { shift: false, toggle: true }))
    .toEqual({ ids: ["a"], anchor: "c", active: "a" });
  expect(nextRowSelection(rows, ["a", "c", "e"], "a", "a", "a", { shift: false, toggle: true }))
    .toEqual({ ids: ["c", "e"], anchor: "a", active: "c" });
  expect(nextRowSelection(rows, ["c"], "c", "c", "c", { shift: false, toggle: true }))
    .toEqual({ ids: [], anchor: "c", active: null });
  expect(nextRowSelection(rows, ["a"], "a", "a", "d", { shift: true, toggle: false }))
    .toEqual({ ids: ["a", "b", "c", "d"], anchor: "a", active: "d" });
  expect(nextRowSelection(rows, ["e"], "e", "e", "c", { shift: true, toggle: false }))
    .toEqual({ ids: ["c", "d", "e"], anchor: "e", active: "c" });
  expect(nextRowSelection(rows, ["a", "e"], "c", "e", "d", { shift: true, toggle: false }))
    .toEqual({ ids: ["c", "d"], anchor: "c", active: "d" });
  expect(nextRowSelection(rows, ["b", "c"], "c", "b", "e", { shift: true, toggle: true }))
    .toEqual({ ids: ["b", "c", "d", "e"], anchor: "c", active: "e" });
  expect(nextRowSelection(["a", "c"], ["b", "c"], "c", "c", "a", { shift: false, toggle: true }))
    .toEqual({ ids: ["a", "c", "b"], anchor: "a", active: "a" });
  expect(nextRowSelection(["a", "c"], ["b", "c"], "c", "c", "a", { shift: false, toggle: false }))
    .toEqual({ ids: ["a"], anchor: "a", active: "a" });
  expect(nextRowSelection(rows, [], null, null, "b", { shift: true, toggle: false }))
    .toEqual({ ids: ["b"], anchor: "b", active: "b" });
  expect(nextRowSelection(rows, ["a"], "a", "a", "z", { shift: false, toggle: true }))
    .toEqual({ ids: ["a"], anchor: "a", active: "a" });
});

test.describe("card list commands", () => {
test.beforeEach(async ({ page }) => {
  await installToken(page);
});

function list(page: Page) {
  return page.getByRole("region", { name: "Card List" });
}

function row(page: Page, name: string) {
  return list(page).getByRole("row", { name: new RegExp(name) });
}

async function selectedNames(page: Page): Promise<string[]> {
  return list(page).locator("tbody tr[aria-selected='true']").evaluateAll((elements) =>
    elements.map((element) => (element.querySelector("td")?.textContent ?? "").trim()));
}

async function saveEditor(page: Page) {
  const save = page.getByRole("button", { name: "Save set", exact: true });
  const completed = page.waitForResponse((response) => response.url().endsWith("/api/workspace/save"));
  await save.click();
  expect((await completed).ok()).toBe(true);
  await expect(save).toBeDisabled();
}

test("selects several cards and deletes that selection", async ({ page }) => {
  const set = await initSet("Row selection", "ROW");
  for (const name of ["Ash", "Birch", "Cedar", "Dogwood"]) {
    await createCard(set, { name, type: "Creature" });
  }
  await openSet(page, set, "Row selection");
  const header = list(page).locator(".pane-header-actions");
  await expect(header.getByRole("button")).toHaveText(["Add Card", "Remove Card(s)", "", ""]);
  await expect(header.getByRole("button", { name: "Pop out Card List" })).toBeVisible();
  await expect(header.getByRole("button", { name: "Close Card List" })).toBeVisible();
  await expect(header.getByRole("button", { name: "Remove Card(s)", exact: true })).toBeEnabled();
  await expect(page.locator(".toolbar")).toHaveCount(0);
  await expect(page.getByRole("menu", { name: "Cards" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cards", exact: true })).toHaveAttribute("aria-pressed", "true");
  const fields = page.getByRole("region", { name: "Card Fields" });
  await expect(fields.getByRole("button", { name: "Set illustration" })).toBeEnabled();

  const label = list(page).getByRole("button", { name: "Reorder Name column" });
  expect(await label.getAttribute("title")).toBeNull();
  await label.hover();
  await expect(label).toHaveCSS("cursor", "grab");
  await expect(label).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(list(page).getByRole("button", { name: "Sort by Name" })).toHaveAttribute("title", /Sort by Name/);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const edit = page.getByRole("menu", { name: "Edit" });
  const { os } = await api("/api/health");
  await expect(edit.getByRole("menuitem", { name: `Add Card (${os === "macos" ? "Command" : "Ctrl"}+N)` })).toBeEnabled();
  await expect(edit.getByRole("menuitem", { name: "Remove Card(s) (Delete)" })).toBeEnabled();
  await expect(edit.getByRole("menuitem", { name: "Set illustration" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();

  await header.getByRole("button", { name: "Add Card", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add card" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await row(page, "Ash").click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Ash");
  await expect.poll(() => selectedNames(page)).toEqual(["Ash"]);
  await expect(fields.getByRole("button", { name: "Set illustration" })).toBeEnabled();
  await fields.getByRole("button", { name: "Set illustration" }).click();
  const art = page.getByRole("dialog", { name: "Set illustration" });
  await expect(art).toBeVisible();
  await art.getByRole("button", { name: "Cancel" }).click();

  await row(page, "Cedar").click({ modifiers: ["Control"] });
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Cedar");
  await expect.poll(() => selectedNames(page)).toEqual(["Ash", "Cedar"]);

  await row(page, "Ash").click();
  await expect.poll(() => selectedNames(page)).toEqual(["Ash"]);

  await row(page, "Cedar").click({ modifiers: ["Shift"] });
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Cedar");
  await expect.poll(() => selectedNames(page)).toEqual(["Ash", "Birch", "Cedar"]);

  await row(page, "Birch").click({ modifiers: ["Control"] });
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Cedar");
  await expect.poll(() => selectedNames(page)).toEqual(["Ash", "Cedar"]);

  await row(page, "Dogwood").click({ modifiers: ["Shift"] });
  await expect.poll(() => selectedNames(page)).toEqual(["Birch", "Cedar", "Dogwood"]);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Dogwood");

  await row(page, "Ash").click({ modifiers: ["Control", "Shift"] });
  await expect.poll(() => selectedNames(page)).toEqual(["Ash", "Birch", "Cedar", "Dogwood"]);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Ash");

  await row(page, "Ash").click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect.poll(() => selectedNames(page)).toEqual(["Ash", "Birch"]);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Birch");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => selectedNames(page)).toEqual(["Cedar"]);

  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Remove Card(s) (Delete)" })).toBeEnabled();
  await page.getByRole("button", { name: "Edit", exact: true }).click();

  await row(page, "Ash").click();
  await row(page, "Dogwood").click({ modifiers: ["Control"] });
  await header.getByRole("button", { name: "Remove Card(s)", exact: true }).click();
  await expect(row(page, "Ash")).toHaveCount(0);
  await expect(row(page, "Dogwood")).toHaveCount(0);
  await expect(row(page, "Birch")).toBeVisible();
  await expect(row(page, "Cedar")).toBeVisible();
  await expect.poll(() => selectedNames(page)).toEqual([]);
  await expect(header.getByRole("button", { name: "Remove Card(s)", exact: true })).toBeDisabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(cardNames(set).sort()).toEqual(["Ash", "Birch", "Cedar", "Dogwood"]);
  await saveEditor(page);
  expect(cardNames(set).sort()).toEqual(["Birch", "Cedar"]);
});

test("deletes both faces when each selected face belongs to one linked card", async ({ page }) => {
  const set = await initSet("Linked delete", "LKD");
  await createCard(set, { name: "Keeper", type: "Creature" });
  await createCard(set, { layout: "modal_dfc", name: "Gate" });
  await openSet(page, set, "Linked delete");
  await row(page, "Gate").click();
  await row(page, "Second face").click({ modifiers: ["Control"] });
  await expect(list(page).locator("tbody tr[aria-selected='true']")).toHaveCount(2);
  await list(page).getByRole("button", { name: "Remove Card(s)", exact: true }).click();
  await expect(row(page, "Gate")).toHaveCount(0);
  await expect(row(page, "Second face")).toHaveCount(0);
  await expect(row(page, "Keeper")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await saveEditor(page);
  expect(readCards(set).map((card) => card.name).sort()).toEqual(["Keeper"]);
});

test("counts linked faces once and selects all matching Card List rows", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { os: "windows" } }));
  const set = await initSet("Select all rows", "SAR");
  await createCard(set, { name: "Keeper" });
  await createCard(set, { layout: "modal_dfc", name: "Gate" });
  await createCard(set, { layout: "token", name: "Spirit" });
  await openSet(page, set, "Select all rows");
  const title = list(page).locator(".pane-header > span");
  const selectedRows = list(page).locator("tbody tr[aria-selected='true']");
  const editButton = page.getByRole("button", { name: "Edit", exact: true });
  const selectAll = page.getByRole("menuitem", { name: "Select All (Ctrl+A)", exact: true });
  await expect.poll(() => title.textContent()).toBe("Card List    3 cards - 1 selected");
  await expect(title).toHaveCSS("white-space", "pre");
  await expect(title).toHaveCSS("font-style", "normal");
  await expect(title).toHaveCSS("font-weight", "600");
  await expect(title.locator("em")).toHaveCSS("font-style", "italic");
  await expect(title.locator("em")).toHaveCSS("font-weight", "400");
  await row(page, "Gate").click();
  await row(page, "Second face").click({ modifiers: ["Control"] });
  await expect(selectedRows).toHaveCount(2);
  await expect(title).toHaveText("Card List 3 cards - 1 selected");

  await page.keyboard.press("Control+a");
  await expect(selectedRows).toHaveCount(4);
  await expect(title).toHaveText("Card List 3 cards - 3 selected");
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toHaveValue("Second face");
  await row(page, "Keeper").click();
  await name.focus();
  await page.keyboard.press("Control+a");
  await expect(selectedRows).toHaveCount(1);
  await expect.poll(() => name.evaluate((element: HTMLInputElement) => element.selectionEnd - element.selectionStart))
    .toBe("Keeper".length);

  await list(page).getByRole("button", { name: "Filter Name", exact: true }).click();
  const filter = page.getByRole("textbox", { name: "Filter Name", exact: true });
  await filter.fill("Gate");
  await filter.press("Enter");
  await editButton.click();
  await selectAll.click();
  await expect(selectedRows).toHaveCount(1);
  await expect(selectedRows).toHaveText(/Gate/);
  await expect(title).toHaveText("Card List 3 cards - 1 selected");
  await list(page).getByRole("button", { name: "Filter Name", exact: true }).click();
  await filter.fill("no matching cards");
  await filter.press("Enter");
  await editButton.click();
  await expect(selectAll).toBeDisabled();
});

test("shares Select All and counts between a detached Card List and its editor", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { os: "macos" } }));
  const set = await initSet("Detached Select All", "DSA");
  await createCard(set, { name: "Ash" });
  await createCard(set, { name: "Birch" });
  await openSet(page, set, "Detached Select All");
  const editButton = page.getByRole("button", { name: "Edit", exact: true });
  await editButton.click();
  await expect(page.getByRole("menuitem", { name: "Select All (Command+A)", exact: true })).toBeEnabled();
  await editButton.click();
  const popupPromise = page.waitForEvent("popup");
  await list(page).getByRole("button", { name: "Pop out Card List" }).click();
  const detached = await popupPromise;
  await row(detached, "Ash").click();
  await detached.keyboard.press("Meta+a");
  await expect(list(detached).locator("tbody tr[aria-selected='true']")).toHaveCount(2);
  await expect(list(detached).locator(".pane-header > span")).toHaveText("Card List 2 cards - 2 selected");
  await list(detached).getByRole("button", { name: "Dock back Card List" }).click();
  await expect(list(page).locator(".pane-header > span")).toHaveText("Card List 2 cards - 2 selected");
});

test("keeps the selection in a detached card list", async ({ page }) => {
  const set = await initSet("Detached selection", "DTS");
  await createCard(set, { name: "Ash", type: "Creature" });
  await createCard(set, { name: "Birch", type: "Creature" });
  await openSet(page, set, "Detached selection");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card List" }).click();
  const popup = await popupPromise;
  const commands = popup.locator(".pane-header-actions");
  await expect(commands.getByRole("button")).toHaveText(["Add Card", "Remove Card(s)", "", ""]);
  await expect(commands.getByRole("button", { name: "Dock back Card List" })).toBeVisible();
  await expect(commands.getByRole("button", { name: "Close Card List" })).toBeVisible();
  await expect(commands.getByRole("button", { name: "Remove Card(s)", exact: true })).toBeEnabled();
  await popup.getByRole("row", { name: /Ash/ }).click();
  await popup.getByRole("row", { name: /Birch/ }).click({ modifiers: ["Control"] });
  await expect(popup.locator("tbody tr[aria-selected='true']")).toHaveCount(2);
  await commands.getByRole("button", { name: "Remove Card(s)", exact: true }).click();
  await expect(popup.locator("tbody tr")).toHaveCount(0);
  await popup.getByRole("button", { name: "Dock back Card List" }).click();
  await expect(list(page).locator("tbody tr")).toHaveCount(0);
});

async function pressCtrlN(target: Page) {
  await target.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: "n",
      code: "KeyN",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    (document.activeElement ?? document.body).dispatchEvent(event);
  });
}

test("adds and removes cards from the keyboard while the card list is active", async ({ page }) => {
  const set = await initSet("Key cards", "KEY");
  await createCard(set, { name: "Ash", type: "Creature" });
  await createCard(set, { name: "Birch", type: "Creature" });
  await openSet(page, set, "Key cards");
  await row(page, "Ash").click({ modifiers: ["Control"] });
  await expect(list(page).locator("tbody tr[aria-selected='true']")).toHaveCount(0);
  await list(page).getByRole("button", { name: "Add Card", exact: true }).focus();
  await page.keyboard.press("Delete");
  await expect(row(page, "Ash")).toBeVisible();
  await expect(row(page, "Birch")).toBeVisible();

  await row(page, "Ash").click();
  await pressCtrlN(page);
  const dialog = page.getByRole("dialog", { name: "Add card" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await name.focus();
  await name.press("End");
  await page.keyboard.press("Delete");
  await pressCtrlN(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(name).toHaveValue("Ash");
  await expect(row(page, "Ash")).toBeVisible();

  await page.getByRole("button", { name: "Set", exact: true }).click();
  await page.keyboard.press("Delete");
  await pressCtrlN(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await page.getByRole("button", { name: "Card List", exact: true }).click();
  await expect(list(page)).toHaveCount(0);
  await page.keyboard.press("Delete");
  await pressCtrlN(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Card List", exact: true }).click();
  await expect(row(page, "Ash")).toBeVisible();
  await expect(row(page, "Birch")).toBeVisible();

  await row(page, "Ash").click();
  await page.keyboard.press("Delete");
  await expect(row(page, "Ash")).toHaveCount(0);
  await expect(row(page, "Birch")).toBeVisible();
  expect(cardNames(set)).toContain("Ash");

  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card List" }).click();
  const popup = await popupPromise;
  await popup.getByRole("row", { name: /Birch/ }).click();
  await page.getByRole("button", { name: "Cards", exact: true }).focus();
  await page.keyboard.press("Delete");
  await expect(popup.getByRole("row", { name: /Birch/ })).toBeVisible();
  await popup.getByRole("row", { name: /Birch/ }).click();
  await popup.keyboard.press("Delete");
  await expect(popup.getByRole("row", { name: /Birch/ })).toHaveCount(0);
  await popup.getByRole("button", { name: "Add Card", exact: true }).focus();
  await pressCtrlN(popup);
  await expect(page.getByRole("dialog", { name: "Add card" })).toBeVisible();
});
});
