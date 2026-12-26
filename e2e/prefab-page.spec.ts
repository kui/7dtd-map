import { expect, type Page, test as baseTest } from "@playwright/test";
import { test } from "./fixtures.ts";

// WHY: only farm_19 and remnant_house_modern_04 have translated prefab labels, and neither has a block named in shapes.json.
const PREFAB_PAGE = "/prefabs/farm_19.html";
const SHAPE_PAGE = "/prefabs/perishton_outlet.html";

declare global {
  interface Window {
    releaseLabels: (file: string) => Promise<void>;
  }
}

/**
 * Holds the first response for each `<language>/<name>.json` inside the page,
 * after its body is parsed, until `releaseLabels` is called for that file.
 */
async function holdLabels(page: Page, ...files: string[]) {
  await page.addInitScript((heldFiles) => {
    const gates = new Map(
      heldFiles.map((file) => [
        `/labels/${file}`,
        {
          used: false,
          arrived: Promise.withResolvers<void>(),
          released: Promise.withResolvers<void>(),
        },
      ]),
    );
    // oxlint-disable-next-line typescript/unbound-method
    const originalJson = Response.prototype.json;
    Response.prototype.json = async function (this: Response) {
      const body: unknown = await originalJson.call(this);
      const gate = gates.get(new URL(this.url).pathname);
      if (gate && !gate.used) {
        gate.used = true;
        gate.arrived.resolve();
        await gate.released.promise;
      }
      return body;
    };
    window.releaseLabels = async (file) => {
      const gate = gates.get(`/labels/${file}`);
      if (!gate) throw new Error(`Not held: ${file}`);
      await gate.arrived.promise;
      gate.released.resolve();
      // WHY: only microtasks separate the release from the label update, so the update is done by the next task.
      await new Promise((resolve) => setTimeout(resolve));
    };
  }, files);
}

async function releaseLabels(page: Page, file: string) {
  await page.evaluate((f) => window.releaseLabels(f), file);
}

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

  test("keeps the prefab label of the last language when an earlier one arrives late", async ({
    page,
  }) => {
    await holdLabels(page, "german/prefabs.json");
    await page.goto(PREFAB_PAGE);
    const prefabLabel = page.locator(".prefab_label");
    await expect(prefabLabel).toHaveText("Soyer Family Farm");

    await page.selectOption("#label-lang", "german");
    await page.selectOption("#label-lang", "french");
    await expect(prefabLabel).toHaveText("Ferme de la famille Soyer");

    await releaseLabels(page, "german/prefabs.json");
    await expect(prefabLabel).toHaveText("Ferme de la famille Soyer");
  });

  for (const lateFile of ["german/blocks.json", "german/shapes.json"]) {
    test(`keeps the block labels of the last language when ${lateFile} arrives late`, async ({
      page,
    }) => {
      await holdLabels(page, "german/prefabs.json", lateFile);
      await page.goto(SHAPE_PAGE);
      const label = blockLabel(page, "terrainFillerAdaptive");
      const shapeLabel = blockLabel(page, "modularRopeTiledSideCentered");
      await expect(label).toHaveText("Adaptive Terrain Filler (POI)");

      await page.selectOption("#label-lang", "german");
      // WHY: the German update must already be waiting for the block labels when the language changes.
      await releaseLabels(page, "german/prefabs.json");
      await page.selectOption("#label-lang", "french");
      await expect(label).toHaveText(
        "Remplissage de terrain - adaptable (point d'intérêt)",
      );
      await expect(shapeLabel).toHaveText("Corde, grimpable");

      await releaseLabels(page, lateFile);
      await expect(label).toHaveText(
        "Remplissage de terrain - adaptable (point d'intérêt)",
      );
      await expect(shapeLabel).toHaveText("Corde, grimpable");
    });
  }

  test("keeps the labels after switching to another language and back", async ({
    page,
  }) => {
    await holdLabels(page, "german/prefabs.json", "french/prefabs.json");
    await page.goto(PREFAB_PAGE);
    const prefabLabel = page.locator(".prefab_label");
    const label = blockLabel(page, "airConditioner");
    await expect(label).toHaveText("Air Conditioner");

    await page.selectOption("#label-lang", "german");
    await page.selectOption("#label-lang", "french");
    await page.selectOption("#label-lang", "german");
    await expect(prefabLabel).toHaveText("Soyer-Familienfarm");
    await expect(label).toHaveText("Klimaanlage");

    for (const file of ["french/prefabs.json", "german/prefabs.json"]) {
      await releaseLabels(page, file);
      await expect(prefabLabel).toHaveText("Soyer-Familienfarm");
      await expect(label).toHaveText("Klimaanlage");
    }
  });

  test("keeps the selected language when the labels of the initial one arrive late", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem("language", "german");
    });
    await holdLabels(page, "german/prefabs.json");
    await page.goto(PREFAB_PAGE);
    const prefabLabel = page.locator(".prefab_label");
    const label = blockLabel(page, "airConditioner");

    await page.selectOption("#label-lang", "french");
    await expect(prefabLabel).toHaveText("Ferme de la famille Soyer");
    await expect(label).toHaveText("Climatiseur");

    await releaseLabels(page, "german/prefabs.json");
    await expect(prefabLabel).toHaveText("Ferme de la famille Soyer");
    await expect(label).toHaveText("Climatiseur");
  });

  test("translates to a language already chosen in another tab", async ({
    page,
    context,
  }) => {
    await page.goto(PREFAB_PAGE);
    const otherTab = await context.newPage();
    await otherTab.goto(PREFAB_PAGE);
    await otherTab.selectOption("#label-lang", "german");
    await expect(otherTab.locator(".prefab_label")).toHaveText(
      "Soyer-Familienfarm",
    );

    await page.selectOption("#label-lang", "german");
    await expect(page.locator(".prefab_label")).toHaveText(
      "Soyer-Familienfarm",
    );
    await expect(blockLabel(page, "airConditioner")).toHaveText("Klimaanlage");
  });

  test("shows the language select and the labels in one language after going back", async ({
    page,
  }) => {
    await page.goto(PREFAB_PAGE);
    await page.selectOption("#label-lang", "german");
    await page.goto(SHAPE_PAGE);
    await page.selectOption("#label-lang", "french");

    // WHY: the browser restores form values just before pageshow, so an earlier check would pass regardless.
    await page.addInitScript(() => {
      window.addEventListener("pageshow", () => {
        document.documentElement.dataset["shown"] = "";
      });
    });
    await page.goBack();
    await expect(page.locator("html[data-shown]")).toBeAttached();
    await expect(page.locator(".prefab_label")).toHaveText(
      "Ferme de la famille Soyer",
    );
    await expect(page.locator("#label-lang")).toHaveValue("french");
  });

  // WHY: the shared fixture rejects the console errors that a failed request causes.
  baseTest(
    "shows English labels for a label file that fails to load",
    async ({ page }) => {
      await page.route("**/labels/german/prefabs.json", (route) =>
        route.fulfill({ status: 503 }),
      );
      await page.route("**/labels/french/blocks.json", (route) =>
        route.fulfill({ status: 503 }),
      );
      await page.goto(PREFAB_PAGE);
      const prefabLabel = page.locator(".prefab_label");
      const label = blockLabel(page, "airConditioner");

      await page.selectOption("#label-lang", "french");
      await expect(prefabLabel).toHaveText("Ferme de la famille Soyer");
      await expect(label).toHaveText("Air Conditioner");

      await page.selectOption("#label-lang", "german");
      await expect(prefabLabel).toHaveText("Soyer Family Farm");
      await expect(label).toHaveText("Klimaanlage");

      await page.selectOption("#label-lang", "french");
      await expect(prefabLabel).toHaveText("Ferme de la famille Soyer");
      await expect(label).toHaveText("Air Conditioner");
    },
  );
});
