import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";
import meshSizes from "../public/prefab-mesh-sizes.json" with { type: "json" };

const MAP_SIZE = 6144;
// WHY: large enough that most trader footprints exceed the minimum highlight size and the map can be scrolled.
const SCALE = 0.5;
const CANVAS_SIZE = MAP_SIZE * SCALE;
const MIN_HIGHLIGHT_PX = 24;

async function openTraderList(page: Page): Promise<Locator> {
  await page.goto("/index.html");
  await page.selectOption("#bundled-map-select", "Navezgane");
  await page.locator("#scale").fill(SCALE.toString());
  await page.locator("#scale").dispatchEvent("input");
  await expect(page.locator("#map")).toHaveJSProperty("width", CANVAS_SIZE, {
    timeout: 40_000,
  });
  await expect(page.locator("#dialog")).not.toHaveAttribute("open", /.*/, {
    timeout: 40_000,
  });
  await page.locator("#prefab-filter").fill("trader");
  const rows = page.locator("#prefabs-list > li");
  // WHY: checked in one evaluation, because the list is empty for a moment between the unfiltered and the filtered rows.
  await expect
    .poll(() =>
      rows.evaluateAll(
        (lis: HTMLElement[]) =>
          lis.length > 0 &&
          lis.every((li) => li.dataset["name"]?.includes("trader")),
      ),
    )
    .toBe(true);
  return rows;
}

/** Waits until the highlight covers the footprint of the row's prefab. */
async function expectHighlightAt(page: Page, row: Locator) {
  const { name, x, z, rotation } = await row.evaluate((li: HTMLElement) => ({
    name: li.dataset["name"] ?? "",
    x: Number(li.dataset["x"]),
    z: Number(li.dataset["z"]),
    rotation: Number(li.dataset["rotation"]),
  }));
  const size = (meshSizes as unknown as Record<string, [number, number]>)[name];
  if (!size) throw new Error(`No mesh size for ${name}`);
  const [width, depth] =
    rotation % 2 === 0 ? [size[0], size[1]] : [size[1], size[0]];
  const expected = [
    (x + MAP_SIZE / 2 + width / 2) * SCALE,
    (MAP_SIZE / 2 - z - depth / 2) * SCALE,
    Math.max(width * SCALE, MIN_HIGHLIGHT_PX),
    Math.max(depth * SCALE, MIN_HIGHLIGHT_PX),
  ].map(Math.round);

  await expect(page.locator("#map-highlight")).toHaveCSS("opacity", "1");
  // WHY: compares center and size, relative to the map canvas.
  await expect
    .poll(async () => {
      const highlight = await page.locator("#map-highlight").boundingBox();
      const canvas = await page.locator("#map").boundingBox();
      if (!highlight || !canvas) return null;
      return [
        highlight.x + highlight.width / 2 - canvas.x,
        highlight.y + highlight.height / 2 - canvas.y,
        highlight.width,
        highlight.height,
      ].map(Math.round);
    })
    .toEqual(expected.map((v) => expect.closeTo(v, -1)));
}

test.describe("prefab list highlight", () => {
  test.describe.configure({ timeout: 90_000 });

  test("follows the hovered row and disappears on leaving it", async ({
    page,
  }) => {
    const rows = await openTraderList(page);
    const highlight = page.locator("#map-highlight");
    await expect(highlight).toHaveCSS("opacity", "0");

    await rows.nth(0).hover();
    await expectHighlightAt(page, rows.nth(0));
    await rows.nth(1).hover();
    await expectHighlightAt(page, rows.nth(1));

    await page.locator("h1").hover();
    await expect(highlight).toHaveCSS("opacity", "0");
  });

  test("disappears when the filter changes", async ({ page }) => {
    const rows = await openTraderList(page);
    // WHY: a real pointer gets a mouseover from whatever replaces the row, which would hide the highlight by itself.
    await rows.first().dispatchEvent("mouseover");
    await expectHighlightAt(page, rows.first());

    await page.locator("#prefab-filter").fill("");
    await expect(page.locator("#map-highlight")).toHaveCSS("opacity", "0");
  });

  test("scrolls the map to the prefab with the jump button", async ({
    page,
  }) => {
    const rows = await openTraderList(page);
    // WHY: a prefab near a map edge cannot be scrolled to the middle of the window.
    const index = await rows.evaluateAll((lis: HTMLElement[]) => {
      const distances = lis.map((li) =>
        Math.hypot(Number(li.dataset["x"]), Number(li.dataset["z"])),
      );
      return distances.indexOf(Math.min(...distances));
    });
    const row = rows.nth(index);
    const offCenter = () =>
      page.locator("#map-highlight").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const { clientWidth, clientHeight } = document.documentElement;
        return Math.max(
          Math.abs(r.x + r.width / 2 - clientWidth / 2),
          Math.abs(r.y + r.height / 2 - clientHeight / 2),
        );
      });

    // WHY: a tap on a touch screen clicks without hovering first.
    await row.locator("button[data-jump-to-map]").dispatchEvent("click");
    await expectHighlightAt(page, row);
    await expect.poll(offCenter).toBeLessThan(20);
  });
});
