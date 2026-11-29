import { expect, test, type Page } from "@playwright/test";
import { createCard, initSet, installToken, openSet, readCards } from "./support";

test.beforeEach(async ({ page }) => {
  await installToken(page);
});

function cardList(page: Page) {
  return page.getByRole("region", { name: "Card List" });
}

function editButton(page: Page) {
  return page.getByRole("button", { name: "Edit", exact: true });
}

for (const platform of [
  { os: "windows", key: "Control", label: "Ctrl" },
  { os: "linux", key: "Control", label: "Ctrl" },
  { os: "macos", key: "Meta", label: "Command" },
]) {
  test(`uses backend ${platform.os} shortcuts for card copy and paste`, async ({ page }) => {
    await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, os: platform.os } }));
    const title = `Clipboard ${platform.os}`;
    const set = await initSet(title, "COP");
    await createCard(set, { name: "Ash", number: "9a" });
    await createCard(set, { name: "Birch" });
    await openSet(page, set, title);
    const list = cardList(page);
    const menu = page.getByRole("menu", { name: "Edit" });
    const copy = menu.getByRole("menuitem", { name: `Copy (${platform.label}+C)` });
    const paste = menu.getByRole("menuitem", { name: `Paste (${platform.label}+V)` });
    const save = page.getByRole("button", { name: "Save set", exact: true });
    await expect(save).toHaveAttribute("title", `Save set (${platform.label}+S)`);
    await editButton(page).click();
    await expect(copy).toBeDisabled();
    await expect(paste).toBeDisabled();
    await expect(menu.getByRole("menuitem", { name: `Add Card (${platform.label}+N)` })).toBeEnabled();
    await editButton(page).click();

    await list.getByRole("cell", { name: "Ash", exact: true }).click();
    await list.getByRole("cell", { name: "Birch", exact: true }).click({ modifiers: ["Shift"] });
    await expect(list.locator("tbody tr[aria-selected='true']")).toHaveCount(2);
    const rules = page.getByRole("textbox", { name: "Rules", exact: true });
    await expect(rules).toHaveAttribute("aria-keyshortcuts", `${platform.key}+B ${platform.key}+I`);
    await expect(page.getByText(`Use ${platform.label}+B for bold or ${platform.label}+I for italics in rules and flavor text.`)).toBeVisible();
    await page.keyboard.press(`${platform.key}+c`);
    await page.keyboard.press(`${platform.key}+v`);
    await expect(list.locator("tbody tr")).toHaveCount(4);
    await expect(list.locator("tbody tr[aria-selected='true']")).toHaveCount(2);
    await expect(list.getByRole("cell", { name: "11", exact: true })).toBeVisible();
    await expect(list.getByRole("cell", { name: "12", exact: true })).toBeVisible();
    expect(readCards(set)).toHaveLength(2);

    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.focus();
    // Observe whether the application cancels the browser's native text shortcuts.
    const defaultPrevented = await name.evaluate((input, modifier) => ["c", "v"].map((key) => {
      const event = new KeyboardEvent("keydown", {
        key, bubbles: true, cancelable: true, ctrlKey: modifier === "Control", metaKey: modifier === "Meta",
      });
      input.dispatchEvent(event);
      return event.defaultPrevented;
    }), platform.key);
    expect(defaultPrevented).toEqual([false, false]);
    await editButton(page).click();
    await menu.getByRole("menuitem", { name: "Undo" }).click();
    await expect(list.locator("tbody tr")).toHaveCount(2);
    await editButton(page).click();
    await expect(paste).toBeEnabled();
    await paste.click();
    await expect(list.locator("tbody tr")).toHaveCount(4);
    await save.click();
    await expect(save).toBeDisabled();
    expect(readCards(set).map((card) => card.number).sort()).toEqual(["10", "11", "12", "9a"]);
  });
}

test("copies through Edit and pastes from a detached Card List", async ({ page }) => {
  await page.route("**/api/health", (route) => route.fulfill({ json: { ok: true, os: "macos" } }));
  const set = await initSet("Detached clipboard", "CLP");
  await createCard(set, { name: "Ash" });
  await openSet(page, set, "Detached clipboard");
  const list = cardList(page);
  await list.getByRole("cell", { name: "Ash", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Edit" });
  await editButton(page).click();
  await menu.getByRole("menuitem", { name: "Copy (Command+C)" }).click();
  const popup = page.waitForEvent("popup");
  await list.getByRole("button", { name: "Pop out Card List" }).click();
  const detached = await popup;
  const detachedList = cardList(detached);
  await detachedList.getByRole("cell", { name: "Ash", exact: true }).click();
  await detached.keyboard.press("Meta+v");
  await expect(detachedList.locator("tbody tr")).toHaveCount(2);
  await detached.keyboard.press("Meta+c");
  await detached.keyboard.press("Meta+v");
  await expect(detachedList.locator("tbody tr")).toHaveCount(3);
  await detachedList.getByRole("button", { name: "Dock back Card List" }).click();
  await expect(list.locator("tbody tr")).toHaveCount(3);
});
