import { expect, test } from "@playwright/test";
import { initSet, installToken, openSet } from "./support";

test.beforeEach(async ({ page }) => {
  await installToken(page);
});

test("opens on Cards and toggles panes from the workspace bar", async ({ page }) => {
  const set = await initSet("Workspace", "WRK");
  await openSet(page, set, "Workspace");

  const bar = page.locator(".workspace-bar");
  await expect(bar.getByRole("button")).toHaveText([
    "Cards", "Card Preview", "Card Fields", "Card List",
    "Set", "Set Info", "Keywords",
    "Statistics", "Placeholder",
    "Terminal",
  ]);
  const height = await bar.evaluate((element) => element.getBoundingClientRect().height);
  expect(height).toBeGreaterThan(70);
  expect(height).toBeLessThan(140);

  const cards = page.getByRole("button", { name: "Cards", exact: true });
  const setButton = page.getByRole("button", { name: "Set", exact: true });
  const statistics = page.getByRole("button", { name: "Statistics", exact: true });
  await expect(cards).toHaveAttribute("aria-pressed", "true");
  await expect(setButton).toHaveAttribute("aria-pressed", "false");
  await expect(statistics).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "Terminal", exact: true })).toHaveAttribute("aria-pressed", "false");
  for (const name of ["Card Preview", "Card Fields", "Card List", "Set Info", "Keywords", "Placeholder"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
  }

  const cardsBox = page.locator(".workspace-box").nth(0);
  const setBox = page.locator(".workspace-box").nth(1);
  expect(await cardsBox.evaluate((element) => getComputedStyle(element).backgroundColor))
    .not.toBe(await setBox.evaluate((element) => getComputedStyle(element).backgroundColor));
  const titleStyle = await cards.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, shadow: style.boxShadow, fontSize: style.fontSize };
  });
  expect(titleStyle.background).toBe("rgba(0, 0, 0, 0)");
  expect(titleStyle.shadow).toBe("none");
  expect(titleStyle.fontSize).toBe("15.6px");
  const box = await cardsBox.boundingBox();
  const title = await cards.boundingBox();
  const barBounds = await bar.boundingBox();
  const pageBg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(await cardsBox.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(pageBg);
  await expect(cardsBox).toHaveCSS("border-top-left-radius", "12px");
  await expect(cardsBox).toHaveCSS("border-bottom-left-radius", "0px");
  await expect(cardsBox).toHaveCSS("border-bottom-width", "0px");
  await expect(cardsBox).toHaveCSS("border-left-color", "rgb(51, 51, 51)");
  const workspace = page.locator(".workspace");
  expect(await workspace.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(pageBg);
  const seam = await cardsBox.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const probe = (x: number, y: number) => {
      const hit = document.elementFromPoint(x, y);
      if (hit?.closest(".workspace-box")) return "tab";
      if (hit?.closest(".workspace")) return "workspace";
      return "other";
    };
    return {
      left: probe(rect.left + 0.5, rect.bottom - 2),
      right: probe(rect.right - 0.5, rect.bottom - 2),
      side: probe(rect.left + 0.5, rect.top + 16),
    };
  });
  expect(seam).toEqual({ left: "workspace", right: "workspace", side: "tab" });
  expect(box!.y + box!.height).toBeGreaterThan(barBounds!.y + barBounds!.height + 4);
  expect(title!.y).toBeGreaterThan(box!.y + 2);
  expect(Math.abs((title!.x + title!.width / 2) - (box!.x + box!.width / 2))).toBeLessThan(8);
  const previewButton = await page.getByRole("button", { name: "Card Preview", exact: true }).boundingBox();
  expect(title!.y + title!.height).toBeLessThan(previewButton!.y);
  await expect(page.getByRole("button", { name: "Card Preview", exact: true })).toHaveCSS("font-size", "15.6px");
  await expect(page.getByRole("button", { name: "Terminal", exact: true })).toHaveCSS("padding-top", "5px");

  await expect(page.getByRole("region", { name: "Card Preview" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Card Fields" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Card List" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Terminal" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Set Info" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Keywords" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Placeholder" })).toHaveCount(0);

  const listButton = page.getByRole("button", { name: "Card List", exact: true });
  const pressed = await listButton.evaluate((element) => getComputedStyle(element).backgroundColor);
  await listButton.click();
  await expect(listButton).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: "Card List" })).toHaveCount(0);
  await expect(cards).toHaveAttribute("aria-pressed", "true");
  expect(await listButton.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(pressed);
  await listButton.click();
  await expect(page.getByRole("region", { name: "Card List" })).toBeVisible();

  await page.getByRole("region", { name: "Card Fields" }).getByRole("button", { name: "Close Card Fields" }).click();
  await expect(page.getByRole("region", { name: "Card Fields" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Card Fields", exact: true })).toHaveAttribute("aria-pressed", "false");

  await page.getByRole("button", { name: "Keywords", exact: true }).click();
  await expect(page.getByRole("button", { name: "Keywords", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(cards).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Card Preview" })).toBeVisible();

  await setButton.click();
  await expect(setButton).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Set Info" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Set name" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Set code" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Design brief" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Keywords" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Card Preview" })).toHaveCount(0);

  await page.getByRole("button", { name: "Keywords", exact: true }).click();
  await expect(page.getByRole("region", { name: "Keywords" }).locator(".pane-body")).toHaveText("hello world");

  const statisticsBox = page.locator(".workspace-box").filter({
    has: page.getByRole("button", { name: "Statistics", exact: true }),
  });
  await statisticsBox.click({ position: { x: 4, y: 4 } });
  await expect(statistics).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Placeholder" }).locator(".pane-body")).toHaveText("hello world");
  await expect(page.getByRole("region", { name: "Set Info" })).toHaveCount(0);
});

test("closes a detached pane from the bar and from the pane", async ({ page }) => {
  const set = await initSet("Detached workspace", "DTW");
  await openSet(page, set, "Detached workspace");

  const previewOpened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Card Preview" }).click();
  const preview = await previewOpened;
  await expect(preview.getByRole("region", { name: "Card Preview" })).toBeVisible();
  await page.getByRole("button", { name: "Card Preview", exact: true }).click();
  await expect.poll(() => preview.isClosed()).toBe(true);
  await expect(page.getByRole("region", { name: "Card Preview" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Card Preview", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Card Preview", exact: true }).click();
  await expect(page.getByRole("region", { name: "Card Preview" })).toBeVisible();

  await page.getByRole("button", { name: "Set", exact: true }).click();
  const keywordsOpened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Keywords" }).click();
  const keywords = await keywordsOpened;
  await expect(keywords.getByText("hello world", { exact: true })).toBeVisible();
  await keywords.getByRole("button", { name: "Close Keywords" }).click();
  await expect.poll(() => keywords.isClosed()).toBe(true);
  await expect(page.getByRole("button", { name: "Keywords", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("region", { name: "Keywords" })).toHaveCount(0);

  const infoOpened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Pop out Set Info" }).click();
  const info = await infoOpened;
  await info.getByRole("textbox", { name: "Set name" }).fill("Popup Name");
  await info.getByRole("button", { name: "Dock back Set Info" }).click();
  await expect(page.getByRole("textbox", { name: "Set name" })).toHaveValue("Popup Name");
  await expect(page.getByRole("button", { name: "Set Info", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("keeps one terminal session across workspaces", async ({ page }) => {
  const set = await initSet("Shared terminal", "SHT");
  await openSet(page, set, "Shared terminal");
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  const terminal = page.getByRole("region", { name: "Terminal" });
  const rows = terminal.locator(".xterm-rows");
  await expect(rows).not.toBeEmpty();
  await terminal.locator(".xterm").evaluate((element) => element.setAttribute("data-live", "same"));
  await terminal.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("echo workspace-terminal-marker");
  await page.keyboard.press("Enter");
  await expect(rows).toContainText("workspace-terminal-marker");

  await page.getByRole("button", { name: "Set", exact: true }).click();
  await expect(page.getByRole("region", { name: "Set Info" })).toBeVisible();
  await expect(terminal.locator(".xterm")).toHaveAttribute("data-live", "same");
  await expect(rows).toContainText("workspace-terminal-marker");

  await page.getByRole("button", { name: "Statistics", exact: true }).click();
  await expect(page.getByRole("region", { name: "Placeholder" }).locator(".pane-body")).toHaveText("hello world");
  await expect(terminal.locator(".xterm")).toHaveAttribute("data-live", "same");
  await expect(rows).toContainText("workspace-terminal-marker");
  expect(await page.locator(".workspace > .pane").evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("aria-label")))).toEqual(["Placeholder", "Terminal"]);
});
