import { mkdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { expect, type Page, test as base } from "@playwright/test";
import { encode } from "fast-png";
import { test } from "./fixtures.ts";

const PREFABS_XML = `<prefabs>
  <decoration type="model" name="abandoned_house_01" position="0,0,0" rotation="0" />
</prefabs>`;

function png(size: number): Buffer {
  const data = new Uint8Array(size * size * 4).fill(255);
  return Buffer.from(encode({ width: size, height: size, data }));
}

/** The sizes of the files in the OPFS workspace. */
function storedSizes(page: Page): Promise<Record<string, number>> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const workspace = await root.getDirectoryHandle("workspace");
    const sizes: Record<string, number> = {};
    for await (const [name, handle] of workspace.entries()) {
      const file = await (handle as FileSystemFileHandle).getFile();
      sizes[name] = file.size;
    }
    return sizes;
  });
}

/** Serves tiny bundled maps. `respond` may delay or fail a map. */
async function openPageWithTinyMaps(
  page: Page,
  respond: (mapName: string) => Promise<number> = () => Promise.resolve(200),
) {
  await page.route("**/maps/*/*", async (route) => {
    const [mapName = "", file = ""] = route
      .request()
      .url()
      .split("/")
      .slice(-2);
    if (file === "map_info.xml") {
      const body = `<MapInfo><property name="HeightMapSize" value="16,16" /></MapInfo>`;
      await route.fulfill({ status: await respond(mapName), body });
    } else if (file === "prefabs.xml") {
      await route.fulfill({ body: PREFABS_XML });
    } else if (file === "spawnpoints.xml") {
      await route.fulfill({ body: "<spawnpoints></spawnpoints>" });
    } else if (file === "dtm_block.raw.gz") {
      await route.fulfill({ body: gzipSync(Buffer.alloc(16 * 16)) });
    } else {
      await route.fulfill({ body: png(16) });
    }
  });
  await page.goto("/index.html");
  const select = page.locator("#bundled-map-select");
  await expect(select.locator("option")).not.toHaveCount(1);
  return {
    select,
    dialog: page.locator("#dialog"),
    expectLoaded: async (mapName: string) => {
      await expect(page.locator("#map-name")).toHaveValue(mapName);
      await expect(page.locator("#dialog")).toBeHidden();
      await expect(select).toHaveValue(mapName);
    },
  };
}

/** Sends drag events through the browser, as a drag from the desktop does. */
async function startDrag(page: Page, files: string[]) {
  const cdp = await page.context().newCDPSession(page);
  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  return (
    type: "dragEnter" | "dragOver" | "drop",
    y: number = viewport.height / 2,
  ) =>
    cdp.send("Input.dispatchDragEvent", {
      type,
      x: viewport.width / 2,
      y,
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
  await expect(dialog.locator("#error-message")).toHaveText(
    "Failed to load biomes.png: wrong PNG signature",
  );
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

test("refuses a drag below the page content while processing without a dialog", async ({
  page,
}, testInfo) => {
  const release = Promise.withResolvers<undefined>();
  await page.route("**/maps/Pregen06k01/map_info.xml", async (route) => {
    await release.promise;
    await route.continue();
  });
  const dropped = testInfo.outputPath("prefabs.xml");
  await writeFile(dropped, PREFABS_XML);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/index.html");
  const dialog = page.locator("#dialog");
  await page.locator("#bundled-map-select").selectOption("Pregen06k01");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.evaluate(() => {
    const show = (e: DragEvent) => {
      const target = e.target instanceof Element ? e.target.nodeName : "?";
      document.title = `${e.type}@${target} canceled=${String(e.defaultPrevented)} effect=${e.dataTransfer?.dropEffect ?? "?"}`;
    };
    window.addEventListener("dragover", show);
  });

  const drag = await startDrag(page, [dropped]);
  await drag("dragEnter", 300);
  await drag("dragOver", 300);
  // WHY: Chromium sends only dragenter and dragleave on the first move to another element.
  await drag("dragOver", 805);
  await drag("dragOver", 805);
  await expect(page).toHaveTitle("dragover@HTML canceled=true effect=none");
  await drag("drop", 805);
  await expect(dialog).toBeHidden();

  release.resolve(undefined);
  await expect(page.locator("#prefabs-list li")).not.toHaveCount(0, {
    timeout: 20_000,
  });
});

// WHY: `base` because the shared fixture fails a test on console errors, and a failed load logs one.
base("shows that the browser storage is full", async ({ page, baseURL }) => {
  await page.goto("/index.html");
  await page.locator("#files").evaluate((input: HTMLInputElement) => {
    input.webkitdirectory = false;
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Storage.overrideQuotaForOrigin", {
    origin: baseURL ?? "",
    quotaSize: 1000,
  });

  await page.locator("#files").setInputFiles([
    {
      name: "prefabs.xml",
      mimeType: "text/xml",
      buffer: Buffer.alloc(100_000, " "),
    },
  ]);

  await expect(page.locator("#error-message")).toHaveText(
    /^Failed to load prefabs\.xml: .*quota/i,
  );
  expect(await storedSizes(page)).toEqual({});
});

// WHY: `base` because the shared fixture fails a test on console errors, and a failed load logs one.
base("a file that fails to load changes nothing", async ({ page }) => {
  await page.goto("/index.html");
  await page.locator("#files").evaluate((input: HTMLInputElement) => {
    input.webkitdirectory = false;
  });
  const dialog = page.locator("#dialog");
  const pick = (name: string, buffer: Buffer) =>
    page.locator("#files").setInputFiles([{ name, mimeType: "", buffer }]);
  const failToLoad = async (name: string) => {
    await pick(name, Buffer.from("junk"));
    await expect(page.locator("#error-message")).toHaveText(
      `Failed to load ${name}: wrong PNG signature`,
    );
    await dialog.getByRole("button", { name: "Close" }).click();
  };

  await failToLoad("splat3.png");
  expect(await storedSizes(page)).toEqual({});
  await expect(page.locator("body")).not.toHaveClass(/\buse-splat3-png\b/);

  await pick("splat3.png", png(16));
  await expect(page.locator("body")).toHaveClass(/\buse-splat3-png\b/);
  await expect(dialog).toBeHidden();
  const stored = await storedSizes(page);
  expect(Object.keys(stored)).toEqual(["splat3.png"]);
  expect(stored["splat3.png"]).toBeGreaterThan(0);

  await failToLoad("splat3_processed.png");
  expect(await storedSizes(page)).toEqual(stored);
  await page.reload();
  await expect(page.locator("body")).toHaveClass(/\buse-splat3-png\b/);
});

// WHY: `base` because the shared fixture fails a test on console errors, and a failed load logs one.
base("an empty file does not replace the stored one", async ({ page }) => {
  await page.goto("/index.html");
  await page.locator("#files").evaluate((input: HTMLInputElement) => {
    input.webkitdirectory = false;
  });
  const dialog = page.locator("#dialog");
  const pick = (files: Record<string, Buffer>) =>
    page.locator("#files").setInputFiles(
      Object.entries(files).map(([name, buffer]) => ({
        name,
        mimeType: "",
        buffer,
      })),
    );
  await pick({
    "prefabs.xml": Buffer.from(PREFABS_XML),
    "dtm.raw": Buffer.alloc(16 * 16 * 2),
  });
  await expect(page.locator("#prefabs-list li")).toHaveCount(1);
  await expect(dialog).toBeHidden();
  const stored = await storedSizes(page);
  expect(Object.keys(stored).toSorted()).toEqual([
    "dtm_block.raw.gz",
    "prefabs.xml",
  ]);

  for (const name of ["prefabs.xml", "dtm.raw"]) {
    await pick({ "biomes.png": png(16), [name]: Buffer.alloc(0) });
    await expect(page.locator("#error-message")).toHaveText(
      `Failed to load ${name}: the file is empty`,
    );
    expect(await storedSizes(page)).toEqual(stored);
    await dialog.getByRole("button", { name: "Close" }).click();
  }
});

base(
  "loads a corrected file that is picked again",
  async ({ page }, testInfo) => {
    const file = testInfo.outputPath("biomes.png");
    await writeFile(file, "junk");
    await page.goto("/index.html");
    // WHY: Chromium skips change only for the same files, not for the same folder.
    await page.locator("#files").evaluate((input: HTMLInputElement) => {
      input.webkitdirectory = false;
    });
    const cdp = await page.context().newCDPSession(page);
    // WHY: setInputFiles() dispatches change by itself, even if the browser would not.
    const pickFile = async () => {
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeId } = await cdp.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: "#files",
      });
      await cdp.send("DOM.setFileInputFiles", { nodeId, files: [file] });
    };

    await pickFile();
    await expect(page.locator("#error-message")).toHaveText(
      "Failed to load biomes.png: wrong PNG signature",
    );
    await page
      .locator("#dialog")
      .getByRole("button", { name: "Close" })
      .click();
    await writeFile(file, png(16));
    await pickFile();

    await expect
      .poll(async () => (await storedSizes(page))["biomes.png"] ?? 0)
      .toBeGreaterThan(0);
    await expect(page.locator("#dialog")).toBeHidden();
  },
);

// WHY: the tests below press keys because selectOption() dispatches change by itself, even if the browser would not.
test("steps through the bundled maps with the keyboard", async ({ page }) => {
  const { select, expectLoaded } = await openPageWithTinyMaps(page);

  for (const [key, mapName] of [
    ["ArrowDown", "Navezgane"],
    ["ArrowDown", "Pregen06k01"],
    ["ArrowDown", "Pregen06k02"],
    ["p", "Pregen08k01"],
  ] as const) {
    await select.press(key);
    await expectLoaded(mapName);
  }
});

test("loading and drawing the map wait for each other", async ({ page }) => {
  const { select, dialog, expectLoaded } = await openPageWithTinyMaps(page);
  const canvas = page.locator("#map");
  const scale = page.locator("#scale");
  /** Takes the lock of the workspace, as another tab would. */
  const hold = (mode: LockMode) =>
    page.evaluateHandle(async (lockMode) => {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      await new Promise<void>((granted) => {
        void navigator.locks.request("workspace", { mode: lockMode }, () => {
          granted();
          return promise;
        });
      });
      return { release: () => resolve(undefined) };
    }, mode);
  const expectWaiting = (mode: LockMode) =>
    expect
      .poll(() =>
        page.evaluate(async () =>
          (await navigator.locks.query()).pending?.map((lock) => lock.mode),
        ),
      )
      .toEqual([mode]);

  const draw = await hold("shared");
  await select.press("n");
  await expectWaiting("exclusive");
  await expect(dialog).toBeVisible();
  expect(await storedSizes(page)).toEqual({});
  await draw.evaluate(({ release }) => release());
  await expectLoaded("Navezgane");
  await scale.fill("1");
  await expect(canvas).toHaveJSProperty("width", 16);

  const load = await hold("exclusive");
  await scale.fill("0.5");
  await expectWaiting("shared");
  await expect(canvas).toHaveJSProperty("width", 16);
  await load.evaluate(({ release }) => release());
  await expect(canvas).toHaveJSProperty("width", 8);
});

// WHY: `base` because a choice that is refused while clearing logs an error.
base(
  "loads the same bundled map again after another change",
  async ({ page }) => {
    const { select, expectLoaded } = await openPageWithTinyMaps(page);
    await select.press("n");
    await expectLoaded("Navezgane");

    await page.locator("#clear-map").click();
    await expect(select).toHaveValue("");
    // WHY: nothing on the page shows when clearing ends, and a choice before that is refused.
    await expect(async () => {
      await expect(page.locator("#dialog")).toBeHidden();
      await select.press("n");
      await expect(page.locator("#map-name")).toHaveValue("Navezgane", {
        timeout: 500,
      });
    }).toPass();
    await expectLoaded("Navezgane");

    await page.locator("#files").evaluate((input: HTMLInputElement) => {
      input.webkitdirectory = false;
    });
    await page
      .locator("#files")
      .setInputFiles([
        { name: "biomes.png", mimeType: "image/png", buffer: png(16) },
      ]);
    await expect(select).toHaveValue("");
    await expect(page.locator("#dialog")).toBeHidden();
    await select.press("n");
    await expectLoaded("Navezgane");
  },
);

base(
  "loads a bundled map that is chosen again after it failed",
  async ({ page }) => {
    let status = 500;
    const { select, dialog, expectLoaded } = await openPageWithTinyMaps(
      page,
      () => Promise.resolve(status),
    );

    const logged = page.waitForEvent("console", (message) =>
      message.text().includes("Failed to load map_info.xml"),
    );
    await select.press("n");
    await expect(page.locator("#error-message")).toBeVisible();
    await logged;
    await expect(page.locator("#prefabs-list li")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    status = 200;
    await select.press("n");

    await expect(page.locator("#prefabs-list li")).toHaveCount(1);
    await expectLoaded("Navezgane");
  },
);

for (const { outcome, status, shown } of [
  { outcome: "succeeds", status: 200, shown: "Pregen06k01" },
  { outcome: "fails", status: 500, shown: "" },
]) {
  base(
    `loads a refused bundled map once the first load ${outcome}`,
    async ({ page }) => {
      const release = Promise.withResolvers<undefined>();
      const { select, dialog, expectLoaded } = await openPageWithTinyMaps(
        page,
        async (mapName) => {
          if (mapName === "Navezgane") return 200;
          await release.promise;
          return status;
        },
      );
      await select.press("p");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      await select.press("n");
      await expect(dialog).toBeVisible();
      await expect(select).toHaveValue("");

      release.resolve(undefined);
      if (status === 200) await expect(dialog).toBeHidden();
      else await dialog.getByRole("button", { name: "Close" }).click();
      await expect(select).toHaveValue(shown);
      await select.press("n");
      await expectLoaded("Navezgane");
    },
  );
}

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

// WHY: `base` because the shared fixture fails a test on console errors, and a failed load logs one.
base(
  "keeps the map name if a failure changes no file",
  async ({ page }, testInfo) => {
    const createFolder = async (
      name: string,
      files: Record<string, string>,
    ) => {
      const folder = testInfo.outputPath(name);
      await mkdir(folder);
      for (const [file, text] of Object.entries(files)) {
        await writeFile(`${folder}/${file}`, text);
      }
      return folder;
    };
    const mapA = await createFolder("Map A", { "prefabs.xml": PREFABS_XML });
    const broken = await createFolder("Broken", { "biomes.png": "junk" });
    const empty = await createFolder("Empty", {
      "map_info.xml": "<MapInfo></MapInfo>",
      "prefabs.xml": "",
    });
    const { select, dialog } = await openPageWithTinyMaps(page, () =>
      Promise.resolve(500),
    );
    const mapName = page.locator("#map-name");
    const files = page.locator("#files");
    const drop = async (folder: string) => {
      const drag = await startDrag(page, [folder]);
      await drag("dragEnter");
      await drag("dragOver");
      await drag("drop");
    };
    await files.setInputFiles(mapA);
    await expect(page.locator("#prefabs-list li")).toHaveCount(1);
    await expect(dialog).toBeHidden();
    const stored = await storedSizes(page);
    // WHY: the name must also change at once, before the failure takes it back.
    await page.evaluate(() => {
      document.querySelector("#map-name")?.addEventListener("input", (e) => {
        const { value } = e.target as HTMLInputElement;
        document.title += `[${value}]`;
      });
    });

    const failures: [string, RegExp, () => Promise<unknown>][] = [
      ["Broken", /biomes\.png: wrong PNG/, () => files.setInputFiles(broken)],
      ["Empty", /prefabs\.xml: .* empty/, () => files.setInputFiles(empty)],
      ["Broken", /biomes\.png: wrong PNG/, () => drop(broken)],
      ["Empty", /prefabs\.xml: .* empty/, () => drop(empty)],
      ["Navezgane", /map_info\.xml/, () => select.press("n")],
      [
        "",
        /Failed to remove prefabs\.xml/,
        async () => {
          // WHY: the browser does not remove a file that has an open writable.
          await page.evaluate(async () => {
            const root = await navigator.storage.getDirectory();
            const workspace = await root.getDirectoryHandle("workspace");
            const file = await workspace.getFileHandle("prefabs.xml");
            Object.assign(window, { writable: await file.createWritable() });
          });
          await page.locator("#clear-map").click();
        },
      ],
    ];
    for (const [attempted, error, fail] of failures) {
      await page.evaluate(() => {
        document.title = "";
      });
      await fail();
      await expect(page.locator("#error-message")).toHaveText(error);
      await expect(page).toHaveTitle(`[${attempted}][Map A]`);
      await expect(mapName).toHaveValue("Map A");
      // WHY: Chromium also lists a swap file while a writable is open.
      expect(await storedSizes(page)).toMatchObject(stored);
      await dialog.getByRole("button", { name: "Close" }).click();
    }

    await page.reload();
    await expect(mapName).toHaveValue("Map A");
    await expect(page.locator("#prefabs-list li")).toHaveCount(1);
  },
);

// WHY: `base` because the shared fixture fails a test on console errors, and a failed load logs one.
base(
  "a failed load keeps the map name that another tab has stored",
  async ({ page, context }, testInfo) => {
    const release = Promise.withResolvers<undefined>();
    const { select } = await openPageWithTinyMaps(page, async () => {
      await release.promise;
      return 500;
    });
    const folder = testInfo.outputPath("My World");
    await mkdir(folder);
    await writeFile(`${folder}/prefabs.xml`, PREFABS_XML);
    const other = await context.newPage();
    await other.goto("/index.html");
    const otherName = other.locator("#map-name");

    await select.press("n");
    await expect(page.locator("#map-name")).toHaveValue("Navezgane");
    await other.locator("#files").setInputFiles(folder);
    await expect(otherName).toHaveValue("My World");
    release.resolve(undefined);

    await expect(page.locator("#error-message")).toBeVisible();
    await expect(page.locator("#map-name")).toHaveValue("");
    await expect(other.locator("#prefabs-list li")).toHaveCount(1);
    await other.reload();
    await expect(otherName).toHaveValue("My World");
    await expect(other.locator("#prefabs-list li")).toHaveCount(1);
  },
);
