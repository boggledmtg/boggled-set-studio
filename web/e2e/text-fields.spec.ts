import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { createCard, initSet, installToken, openSet, readCards } from "./support";

test("adds scoped text fields, edits values, and saves removals", async ({ page }) => {
  await installToken(page);
  const set = await initSet("Text Fields", "TXT");
  await createCard(set, { name: "Ash" });
  await createCard(set, { name: "Birch" });
  await openSet(page, set, "Text Fields");
  const cards = page.getByRole("region", { name: "Card Fields" });
  const info = page.getByRole("region", { name: "Set Info" });
  const workspace = (name: string) => page.getByRole("button", { name, exact: true });
  const values = () => JSON.parse(readFileSync(join(set, "set.json"), "utf8")).boggled;
  const field = (name: string) => info.getByRole("textbox", { name, exact: true });
  for (const label of ["Lore", "Art direction", "Notes"]) {
    await expect(cards.getByRole("textbox", { name: label, exact: true })).toBeVisible();
  }
  await cards.getByRole("textbox", { name: "Notes", exact: true }).fill("Original note");
  await workspace("Set").click();
  for (const label of ["Lore", "Art direction", "Notes"]) {
    await expect(field(label)).toBeVisible();
  }
  await field("Lore").fill("The founding myth");
  await info.getByRole("textbox", { name: "Field name" }).fill("Balance notes");
  await info.getByRole("button", { name: "Add text field" }).click();
  await expect(info.getByRole("button", { name: "Remove Balance notes from cards" })).toBeVisible();
  await expect(field("Balance notes")).toHaveCount(0);
  await info.getByRole("combobox", { name: "Applies to" }).selectOption("set");
  await info.getByRole("textbox", { name: "Field name" }).fill("World history");
  await info.getByRole("button", { name: "Add text field" }).click();
  await expect(field("World history")).toBeVisible();
  await field("World history").fill("The old empire");

  await workspace("Cards").click();
  const balance = cards.getByRole("textbox", { name: "Balance notes", exact: true });
  await balance.fill("Try three mana");
  await expect(cards.getByRole("textbox", { name: "World history", exact: true })).toHaveCount(0);
  expect(values()).not.toHaveProperty("textFields");
  expect(readCards(set).every((card) => !("customText" in (card.boggled as object)))).toBe(true);
  const save = page.getByRole("button", { name: "Save set" });
  async function saveToDisk() {
    const response = page.waitForResponse((response) => response.url().endsWith("/api/workspace/save"));
    await save.click();
    expect((await response).ok()).toBe(true);
    await expect(save).toBeDisabled();
  }
  await saveToDisk();
  const ash = () => readCards(set).find((card) => card.name === "Ash")?.boggled;
  const birch = () => readCards(set).find((card) => card.name === "Birch")?.boggled;
  expect(ash()).toMatchObject({ designNotes: "Original note", customText: { balanceNotes: "Try three mana" } });
  expect(birch()).toMatchObject({ customText: { balanceNotes: "" } });
  expect(values()).toMatchObject({ lore: "The founding myth", customText: { worldHistory: "The old empire" } });

  await workspace("Set").click();
  await info.getByRole("button", { name: "Remove Balance notes from cards" }).click();
  await expect(info.getByRole("button", { name: "Remove Balance notes from cards" })).toHaveCount(0);
  await info.getByRole("button", { name: "Remove Lore from set" }).click();
  await expect(field("Lore")).toHaveCount(0);
  expect(values().lore).toBe("The founding myth");
  expect(ash()).toHaveProperty("customText.balanceNotes", "Try three mana");
  for (const command of ["Undo", "Redo"]) {
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await page.getByRole("menuitem", { name: command, exact: true }).click();
    if (command === "Undo") await expect(field("Lore")).toHaveValue("The founding myth");
    else await expect(field("Lore")).toHaveCount(0);
  }
  await workspace("Cards").click();
  await expect(balance).toHaveCount(0);
  await expect(cards.getByRole("textbox", { name: "Lore", exact: true })).toBeVisible();
  await saveToDisk();
  expect(values()).not.toHaveProperty("lore");
  expect(ash()).not.toHaveProperty("customText");
  expect(birch()).not.toHaveProperty("customText");

  await openSet(page, set, "Text Fields");
  await expect(balance).toHaveCount(0);
  await workspace("Set").click();
  await expect(field("World history")).toHaveValue("The old empire");
  await expect(field("Lore")).toHaveCount(0);
});
