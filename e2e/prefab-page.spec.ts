import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";

// WHY: only farm_19 and remnant_house_modern_04 have translated prefab labels, and neither has a block named in shapes.json.
const PREFAB_PAGE = "/prefabs/farm_19.html";
const SHAPE_PAGE = "/prefabs/perishton_outlet.html";

function blockLabel(page: Page, blockName: string) {
  return page
    .locator("#blocks .block")
    .filter({ has: page.getByText(blockName, { exact: true }) })
    .locator(".block_label");
}

test.describe("prefab page", () => {
  test("translates the prefab and block labels to the selected language", async ({
    page,
  }) => {
    await page.goto(PREFAB_PAGE);
    const prefabLabel = page.locator(".prefab_label");
    const label = blockLabel(page, "airConditioner");
    await expect(prefabLabel).toHaveText("Soyer Family Farm");
    await expect(label).toHaveText("Air Conditioner");

    await page.selectOption("#label-lang", "german");
    await expect(prefabLabel).toHaveText("Soyer-Familienfarm");
    await expect(label).toHaveText("Klimaanlage");

    // WHY: loading with a remembered language is a different path from selecting one.
    await page.reload();
    await expect(prefabLabel).toHaveText("Soyer-Familienfarm");
    await expect(label).toHaveText("Klimaanlage");
  });

  test("translates a block label found only in the shape names", async ({
    page,
  }) => {
    await page.goto(SHAPE_PAGE);
    const label = blockLabel(page, "modularRopeTiledSideCentered");
    await expect(label).toHaveText("Rope, Climbable");

    await page.selectOption("#label-lang", "german");
    await expect(label).toHaveText("Seil, kletterbar");
  });
});
