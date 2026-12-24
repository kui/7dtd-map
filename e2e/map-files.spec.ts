import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

test("opens a map folder through the file input", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/index.html");
  const showTerrain = page.locator("#terrain-viewer-show");
  await expect(showTerrain).toBeDisabled();

  await page.locator("#files").setInputFiles("public/maps/Pregen06k01");

  const slow = { timeout: 40_000 };
  await expect(page.locator("#map-name")).toHaveValue("Pregen06k01");
  // WHY: HeightMapSize is 6144 and the default render scale is 0.12.
  await expect(page.locator("#map")).toHaveJSProperty("width", 737, slow);
  await expect(page.locator("#map")).toHaveJSProperty("height", 737, slow);
  await expect(page.locator("#prefabs-list li")).not.toHaveCount(0, slow);
  await expect(showTerrain).toBeEnabled(slow);
  await expect(page.locator("#dialog")).toBeHidden(slow);
  // WHY: the folder has splat3.png but no splat3_processed.png.
  await expect(page.locator("body")).toHaveClass(/\buse-splat3-png\b/);
});
