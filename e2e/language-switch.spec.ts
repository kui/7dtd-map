import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";
import meshSizes from "../public/prefab-mesh-sizes.json" with { type: "json" };

const MAP_SIZE = 6144;
const HOUSE = "remnant_house_modern_04";
const SLOW = { timeout: 15_000 };

/** Holds the prefab labels of `language` until the returned function is called. */
async function holdLabels(page: Page, language: string) {
  const gate = Promise.withResolvers<void>();
  await page.route(`**/labels/${language}/prefabs.json`, async (route) => {
    await gate.promise;
    await route.continue();
  });
  return async () => {
    const response = page.waitForResponse(`**/labels/${language}/prefabs.json`);
    gate.resolve();
    await (await response).finished();
    // WHY: lets the page run through the awaits that follow the response.
    await page.waitForTimeout(500);
  };
}

/** Opens the bundled Navezgane map and returns the canvas position of `HOUSE`. */
async function openMap(page: Page) {
  await page.goto("/index.html");
  await page.selectOption("#bundled-map-select", "Navezgane");
  const house = page.locator(`#prefabs-list > li[data-name="${HOUSE}"]`);
  await expect(house).toHaveCount(1, { timeout: 40_000 });
  await expect(page.locator("#map")).toHaveJSProperty("width", 737, {
    timeout: 40_000,
  });
  await expect(page.locator("#dialog")).not.toHaveAttribute("open", /.*/, {
    timeout: 40_000,
  });
  const [x, z] = await house.evaluate((li: HTMLElement) => [
    Number(li.dataset["x"]),
    Number(li.dataset["z"]),
  ]);
  const [width, depth] = meshSizes[HOUSE] as [number, number];
  const scale = 737 / MAP_SIZE;
  return {
    x: (x + MAP_SIZE / 2 + width / 2) * scale,
    y: (MAP_SIZE / 2 - z - depth / 2) * scale,
  };
}

test.describe("language switch on the map", () => {
  test.describe.configure({ timeout: 90_000 });

  test("updates the flag info and the shown tooltip", async ({ page }) => {
    const position = await openMap(page);
    await page.locator("#map").click({ position });
    const flag = page.locator("#mark-prefab");
    const tooltip = page.locator("#prefab-tooltip");
    await expect(flag).toContainText("Ruined Residence", SLOW);
    await expect(tooltip).toContainText("Ruined Residence", SLOW);

    await page.selectOption("#label-lang", "german");
    await expect(flag).toContainText("Wohnhausruine", SLOW);
    await expect(tooltip).toContainText("Wohnhausruine", SLOW);
    await expect(tooltip).toBeVisible();
  });

  test("ignores labels of a language that is no longer selected", async ({
    page,
  }) => {
    const releaseFrench = await holdLabels(page, "french");
    const position = await openMap(page);
    await page.selectOption("#label-lang", "french");
    await page.locator("#map").click({ position });
    await expect(page.locator("#mark-coods")).not.toContainText("E/W: -,");

    await page.selectOption("#label-lang", "italian");
    const flag = page.locator("#mark-prefab");
    const tooltip = page.locator("#prefab-tooltip");
    await expect(flag).toContainText("Residence in rovina", SLOW);
    await expect(tooltip).toContainText("Residence in rovina", SLOW);
    await releaseFrench();
    await expect(flag).toContainText("Residence in rovina");
    await expect(tooltip).toContainText("Residence in rovina");
  });

  test("keeps the tooltip hidden when the cursor left during the load", async ({
    page,
  }) => {
    const releaseGerman = await holdLabels(page, "german");
    const position = await openMap(page);
    const map = page.locator("#map");
    const tooltip = page.locator("#prefab-tooltip");
    await map.click({ position });
    await expect(tooltip).toContainText("Ruined Residence", SLOW);

    await page.selectOption("#label-lang", "german");
    // WHY: a move inside the prefab asks for the tooltip again, now with pending labels.
    await map.hover({ position: { x: position.x + 1, y: position.y } });
    await page.waitForTimeout(200);
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();

    await releaseGerman();
    await expect(page.locator("#mark-prefab")).toContainText("Wohnhausruine");
    await expect(tooltip).toBeHidden();
  });
});

test.describe("language switch and the prefab inspector", () => {
  test("keeps the labels of the latest opening", async ({ page }) => {
    const releaseGerman = await holdLabels(page, "german");
    await page.goto("/index.html");
    await page.selectOption("#label-lang", "german");
    await page.click("#prefab-inspector-show");
    await expect(page.locator("#prefab-inspector-count")).toHaveText("0");
    await page.click("#prefab-inspector-close");

    await page.selectOption("#label-lang", "french");
    await page.click("#prefab-inspector-show");
    const row = page.locator(
      '#prefab-inspector-missings a[href="prefabs/farm_19.html"]',
    );
    await expect(row).toHaveText("Ferme de la famille Soyer / farm_19", SLOW);
    await releaseGerman();
    await expect(row).toHaveText("Ferme de la famille Soyer / farm_19");
  });

  // WHY: the inspector does not follow language changes while open, which is only fine as long as none can happen.
  test("the language select is out of reach while the inspector is open", async ({
    page,
  }) => {
    await page.goto("/index.html");
    const select = page.locator("#label-lang");
    await select.focus();
    await expect(select).toBeFocused();
    await page.click("#prefab-inspector-show");
    await select.focus();
    await expect(select).not.toBeFocused();
  });
});
