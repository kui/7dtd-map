import { mkdir, writeFile } from "node:fs/promises";
import { expect, type Page, test as base } from "@playwright/test";
import { test } from "./fixtures.ts";

const PREFABS_XML = `<prefabs>
  <decoration type="model" name="abandoned_house_01" position="0,0,0" rotation="0" />
</prefabs>`;

/** Sends drag events through the browser, as a drag from the desktop does. */
async function startDrag(page: Page, files: string[]) {
  const cdp = await page.context().newCDPSession(page);
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  return (type: "dragEnter" | "dragOver" | "drop") =>
    cdp.send("Input.dispatchDragEvent", {
      type,
      x: viewport.width / 2,
      y: viewport.height / 2,
      data: { items: [], files, dragOperationsMask: 1 },
    });
}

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

// WHY: `base` because the shared fixture fails a test on console errors, and a failed load logs one.
base("shows a file that fails to load and can load again", async ({ page }) => {
  await page.goto("/index.html");
  const dialog = page.locator("#dialog");
  const files = page.locator("#files-under-test");
  // WHY: #files accepts only a folder, whose order depends on the file system.
  await page.locator("#files").evaluate((input: HTMLInputElement) => {
    input.webkitdirectory = false;
    input.id = "files-under-test";
  });
  const xml = {
    name: "prefabs.xml",
    mimeType: "text/xml",
    buffer: Buffer.from(PREFABS_XML),
  };

  await files.setInputFiles([
    xml,
    { name: "biomes.png", mimeType: "image/png", buffer: Buffer.from("junk") },
  ]);

  await expect(dialog.locator("#error-message")).toBeVisible();
  await expect(dialog.locator("#error-message")).toContainText("biomes.png");
  await expect(dialog.locator("#processing-files")).toBeHidden();
  await expect(page.locator("#prefabs-list li")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  await files.setInputFiles([
    { ...xml, buffer: Buffer.from("<prefabs></prefabs>") },
  ]);
  await expect(page.locator("#prefabs-list li")).toHaveCount(0);
  await expect(dialog).toBeHidden();
});

test("ignores a drag while files are being processed", async ({
  page,
}, testInfo) => {
  const release = Promise.withResolvers<undefined>();
  await page.route("**/maps/Pregen06k01/map_info.xml", async (route) => {
    await release.promise;
    await route.continue();
  });
  const dropped = testInfo.outputPath("prefabs.xml");
  await writeFile(dropped, PREFABS_XML);
  await page.goto("/index.html");
  const progress = page.locator("#processing-files");
  const instructions = page.getByRole("heading", { name: "Drop Files" });
  await page.locator("#bundled-map-select").selectOption("Pregen06k01");
  await expect(progress).toBeVisible();

  const drag = await startDrag(page, [dropped]);
  await drag("dragEnter");
  await drag("dragOver");
  await expect(progress).toBeVisible();
  await drag("drop");
  await expect(progress).toBeVisible();

  await drag("dragEnter");
  await drag("dragOver");
  release.resolve(undefined);
  await expect(page.locator("#dialog")).toBeHidden({ timeout: 20_000 });
  await expect(page.locator("#map-name")).toHaveValue("Pregen06k01");
  await drag("dragOver");
  await expect(instructions).toBeVisible();
  await drag("drop");
  await expect(page.locator("#prefabs-list li")).toHaveCount(1);
  await expect(page.locator("#dialog")).toBeHidden();
});

// WHY: `base` because every ignored file logs a console warning.
base(
  "loads a dropped folder that has more than 100 files",
  async ({ page }, testInfo) => {
    const folder = testInfo.outputPath("My World");
    await mkdir(folder);
    await Promise.all(
      Array.from({ length: 250 }, (_, i) =>
        writeFile(`${folder}/${i.toString().padStart(3, "0")}.txt`, "x"),
      ),
    );
    await writeFile(`${folder}/prefabs.xml`, PREFABS_XML);
    await page.goto("/index.html");

    const drag = await startDrag(page, [folder]);
    await drag("dragEnter");
    await drag("dragOver");
    await expect(
      page.getByRole("heading", { name: "Drop Files" }),
    ).toBeVisible();
    await drag("drop");

    await expect(page.locator("#map-name")).toHaveValue("My World");
    await expect(page.locator("#prefabs-list li")).toHaveCount(1);
    await expect(page.locator("#dialog")).toBeHidden();
  },
);
