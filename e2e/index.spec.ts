import { expect, test as baseTest } from "@playwright/test";
import { test } from "./fixtures.ts";
import gameVersion from "../public/game-version.json" with { type: "json" };

test.describe("index.html", () => {
  test("shows the game version of the data in the heading", async ({
    page,
  }) => {
    await page.goto("/index.html");
    await expect(page.locator("h1")).toHaveText(
      `7 Days to Die Map Renderer v${gameVersion.version}`,
    );
  });

  test("renders the main controls", async ({ page }) => {
    await page.goto("/index.html");
    await expect(page.locator("#map-name")).toBeVisible();
    await expect(page.locator("#prefabs-list")).toBeAttached();
    await expect(page.locator("#min-tier")).toBeVisible();
    await expect(page.locator("#max-tier")).toBeVisible();
    await expect(page.locator("#prefab-filter")).toBeVisible();
    await expect(page.locator("#block-filter")).toBeVisible();
    await expect(page.locator("#label-lang")).toBeVisible();
    await expect(page.locator("#download")).toBeVisible();
  });

  test("language select change is persisted in localStorage", async ({
    page,
  }) => {
    await page.goto("/index.html");
    // WHY: LabelHandler populates the select asynchronously, so wait for options before interacting.
    await expect
      .poll(async () => await page.locator("#label-lang option").count())
      .toBeGreaterThan(1);

    await page.selectOption("#label-lang", "japanese");
    await expect
      .poll(
        async () => await page.evaluate(() => localStorage.getItem("language")),
      )
      .toBe("japanese");
  });

  test("min-tier cannot exceed max-tier — they correct each other", async ({
    page,
  }) => {
    await page.goto("/index.html");
    await page.locator("#max-tier").evaluate((el: HTMLInputElement) => {
      el.value = "2";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator("#min-tier").evaluate((el: HTMLInputElement) => {
      el.value = "4";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const maxValue = await page.locator("#max-tier").inputValue();
    expect(Number(maxValue)).toBeGreaterThanOrEqual(4);
  });

  test("loading and filtering the bundled Navezgane map", async ({ page }) => {
    test.setTimeout(60_000);
    await page.goto("/index.html");

    // WHY: The bundled-map select is populated asynchronously.
    await expect
      .poll(
        async () => await page.locator("#bundled-map-select option").count(),
      )
      .toBeGreaterThan(1);

    /* WHY: Latch dialog open/close via MutationObserver so we can detect
       when processing finishes without polling canvas dimensions prematurely. */
    await page.evaluate(() => {
      const w = globalThis as unknown as {
        __dialogWasOpen?: boolean;
        __dialogClosed?: boolean;
      };
      w.__dialogWasOpen = false;
      w.__dialogClosed = false;
      const dialog = document.getElementById("dialog") as HTMLDialogElement;
      new MutationObserver(() => {
        if (dialog.open) w.__dialogWasOpen = true;
        else if (w.__dialogWasOpen) w.__dialogClosed = true;
      }).observe(dialog, { attributes: true, attributeFilter: ["open"] });
    });

    await page.selectOption("#bundled-map-select", "Navezgane");

    await expect
      .poll(
        async () =>
          await page.evaluate(
            () =>
              (globalThis as unknown as { __dialogWasOpen?: boolean })
                .__dialogWasOpen ?? false,
          ),
      )
      .toBe(true);

    // WHY: Cold workers under parallel test load can take tens of seconds, so allow a generous timeout before asserting canvas dimensions.
    await expect
      .poll(
        async () =>
          await page.evaluate(
            () =>
              (globalThis as unknown as { __dialogClosed?: boolean })
                .__dialogClosed ?? false,
          ),
        { timeout: 40_000 },
      )
      .toBe(true);

    // WHY: Navezgane HeightMapSize is 6144x6144 and the default render scale is 0.12, so the expected canvas size is 6144 * 0.12 = 737.28 -> 737.
    const slow = { timeout: 20_000 };
    await expect
      .poll(
        async () =>
          await page
            .locator("#map")
            .evaluate((c: HTMLCanvasElement) => c.width),
        slow,
      )
      .toBe(737);
    await expect
      .poll(
        async () =>
          await page
            .locator("#map")
            .evaluate((c: HTMLCanvasElement) => c.height),
        slow,
      )
      .toBe(737);

    await expect
      .poll(async () => await page.locator("#prefabs-list li").count(), slow)
      .toBeGreaterThan(0);

    await expect
      .poll(async () => await page.locator("#map-name").inputValue(), slow)
      .toBe("Navezgane");

    await page.click(
      'button[data-input-prefab-filter="trader"]:text-is("All Traders")',
    );
    await expect
      .poll(async () => await page.locator("#prefab-filter").inputValue())
      .toBe("trader");
    await expect
      .poll(async () => await page.locator("#prefabs-list li").count())
      .toBeGreaterThan(0);

    await page.click('button[data-input-prefab-filter=""]');
    await expect
      .poll(async () => await page.locator("#prefab-filter").inputValue())
      .toBe("");

    await page.click(
      'button[data-input-block-filter="(Grace|Super)Corn"]:text-is("Super Corn")',
    );
    await expect
      .poll(async () => await page.locator("#block-filter").inputValue())
      .toBe("(Grace|Super)Corn");
    await expect
      .poll(async () => await page.locator("#prefabs-list li").count())
      .toBeGreaterThan(0);

    await page.locator("#max-tier").evaluate((el: HTMLInputElement) => {
      el.value = "0";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator("#min-tier").evaluate((el: HTMLInputElement) => {
      el.value = "0";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect
      .poll(async () => await page.locator("#prefabs-list li").count())
      .toBe(0);
  });

  test("block filter input stays responsive (freeze regression)", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    // WHY: Collect long-task timings so we can isolate typing-window latency from initial load overhead.
    await page.addInitScript(() => {
      const w = globalThis as unknown as {
        __longtasks?: { start: number; duration: number }[];
      };
      w.__longtasks = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          w.__longtasks?.push({ start: e.startTime, duration: e.duration });
        }
      }).observe({ type: "longtask", buffered: true });
    });

    await page.goto("/index.html");
    await expect
      .poll(
        async () => await page.locator("#bundled-map-select option").count(),
      )
      .toBeGreaterThan(1);

    await page.evaluate(() => {
      const w = globalThis as unknown as {
        __dialogWasOpen?: boolean;
        __dialogClosed?: boolean;
      };
      w.__dialogWasOpen = false;
      w.__dialogClosed = false;
      const dialog = document.getElementById("dialog") as HTMLDialogElement;
      new MutationObserver(() => {
        if (dialog.open) w.__dialogWasOpen = true;
        else if (w.__dialogWasOpen) w.__dialogClosed = true;
      }).observe(dialog, { attributes: true, attributeFilter: ["open"] });
    });
    await page.selectOption("#bundled-map-select", "Navezgane");
    await expect
      .poll(
        async () =>
          await page.evaluate(
            () =>
              (globalThis as unknown as { __dialogClosed?: boolean })
                .__dialogClosed ?? false,
          ),
        { timeout: 40_000 },
      )
      .toBe(true);
    await expect
      .poll(async () => await page.locator("#prefabs-list li").count(), {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);

    const typingStart = await page.evaluate(() => performance.now());
    for (const ch of "stump") {
      await page.locator("#block-filter").press(ch);
      await page.waitForTimeout(230);
    }
    await page.waitForTimeout(2500);

    const durations = await page.evaluate((start) => {
      const w = globalThis as unknown as {
        __longtasks?: { start: number; duration: number }[];
      };
      return (w.__longtasks ?? [])
        .filter((t) => t.start >= start)
        .map((t) => t.duration);
    }, typingStart);
    const maxSingle = durations.length ? Math.max(...durations) : 0;
    const total = durations.reduce((a, b) => a + b, 0);
    // WHY: Thresholds are loose versus the pre-fix baseline (single 1,864ms / total 5,100ms) so CI speed variance does not cause flakes.
    expect(maxSingle).toBeLessThan(500);
    expect(total).toBeLessThan(1500);

    await expect(page.locator("#block-filter")).toHaveValue("stump");
    await expect
      .poll(async () => await page.locator("#prefabs-list > li").count())
      .toBeGreaterThan(0);
    await expect(
      page.locator("#prefabs-list li", { hasText: "treeStumpPOI" }).first(),
    ).toBeAttached();
  });

  test("terrain viewer dialog is wired up with a11y attributes", async ({
    page,
  }) => {
    await page.goto("/index.html");
    const dialog = page.locator("#terrain-viewer-dialog");
    await expect(dialog).toBeAttached();
    await expect(dialog).not.toHaveAttribute("open", /.*/);
    await expect(dialog).toHaveAttribute(
      "aria-labelledby",
      "terrain-viewer-title",
    );

    await expect(page.locator("#terrain-viewer-show")).toBeDisabled();

    await expect(page.locator("#terrain-viewer-close")).toHaveAttribute(
      "aria-label",
      "Close terrain viewer",
    );
  });

  // WHY: headless WebGL logs a driver warning on each canvas resize, which the shared fixture reports as a failure.
  baseTest(
    "terrain viewer follows window resizes while open",
    async ({ page }) => {
      baseTest.setTimeout(60_000);
      // WHY: software WebGL blocks the main thread on every frame, long enough to time out on CI, and this test needs no pixels.
      await page.addInitScript(() => {
        const gl = WebGL2RenderingContext.prototype;
        gl.clear = () => {};
        gl.drawArrays = () => {};
        gl.drawArraysInstanced = () => {};
        gl.drawElements = () => {};
        gl.drawElementsInstanced = () => {};
      });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (!["error", "warning"].includes(m.type())) return;
        if (!m.text().includes("GL Driver Message")) errors.push(m.text());
      });
      await page.goto("/index.html");
      await page.selectOption("#bundled-map-select", "Navezgane");
      const show = page.locator("#terrain-viewer-show");
      await expect(show).toBeEnabled({ timeout: 40_000 });
      await expect(page.locator("#dialog")).not.toHaveAttribute("open", /.*/, {
        timeout: 40_000,
      });
      await show.click();
      const dialog = page.locator("#terrain-viewer-dialog");
      await expect(dialog).toHaveAttribute("open", /.*/, { timeout: 20_000 });

      const canvas = page.locator("#terrain-viewer");
      const size = () =>
        canvas.evaluate((c: HTMLCanvasElement) => [
          c.clientWidth,
          c.clientHeight,
          c.width,
          c.height,
        ]);
      await expect.poll(size).toEqual([1280, 720, 1280, 720]);
      await page.setViewportSize({ width: 1000, height: 600 });
      await expect.poll(size).toEqual([1000, 600, 1000, 600]);
      await page.setViewportSize({ width: 1400, height: 900 });
      await expect.poll(size).toEqual([1400, 900, 1400, 900]);

      // WHY: the close event, which stops the resizing, fires later than the open attribute is removed.
      await dialog.evaluate(
        (d: HTMLDialogElement) =>
          new Promise<void>((resolve) => {
            d.addEventListener("close", () => resolve(), { once: true });
            d.querySelector<HTMLElement>("#terrain-viewer-close")?.click();
          }),
      );
      await page.setViewportSize({ width: 1000, height: 600 });
      // WHY: resize events are dispatched before animation frames, so a leaked listener would have run by the second frame.
      await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      expect(
        await canvas.evaluate((c: HTMLCanvasElement) => [c.width, c.height]),
      ).toEqual([1400, 900]);
      expect(errors).toEqual([]);
    },
  );

  test("prefab inspector dialog opens and closes", async ({ page }) => {
    await page.goto("/index.html");
    const dialog = page.locator("#prefab-inspector-dialog");
    await expect(dialog).toBeAttached();
    await expect(dialog).not.toHaveAttribute("open", /.*/);

    await page.click("#prefab-inspector-show");
    await expect(dialog).toHaveAttribute("open", /.*/);

    await page.click("#prefab-inspector-close");
    await expect(dialog).not.toHaveAttribute("open", /.*/);
  });

  test("dialogs declare native backdrop light-dismiss", async ({ page }) => {
    await page.goto("/index.html");
    await expect(page.locator("#map-info-dialog")).toHaveAttribute(
      "closedby",
      "any",
    );
    await expect(page.locator("#prefab-inspector-dialog")).toHaveAttribute(
      "closedby",
      "any",
    );
  });

  test("prefab inspector dialog closes on backdrop click", async ({ page }) => {
    await page.goto("/index.html");
    // SAFETY: this guards the test's premise; the project supports latest Chrome, where closedby is native.
    expect(
      await page.evaluate(() => "closedBy" in HTMLDialogElement.prototype),
    ).toBe(true);

    const dialog = page.locator("#prefab-inspector-dialog");
    await page.click("#prefab-inspector-show");
    await expect(dialog).toHaveAttribute("open", /.*/);

    const box = await dialog.boundingBox();
    if (!box) throw new Error("dialog has no bounding box");
    // WHY: the removed helper also ignored clicks on the dialog's own padding; keep that behavior locked in.
    await page.mouse.click(box.x + 4, box.y + 4);
    await expect(dialog).toHaveAttribute("open", /.*/);

    const viewport = page.viewportSize();
    if (!viewport) throw new Error("page has no viewport size");
    // WHY: pick a point outside the dialog rect so the click lands on the backdrop instead of dialog content.
    const x = box.x > 0 ? 1 : viewport.width - 1;
    const y = box.y > 0 ? 1 : viewport.height - 1;
    await page.mouse.click(x, y);

    await expect(dialog).not.toHaveAttribute("open", /.*/);
  });

  test("copy-button activates with Enter key", async ({ page }) => {
    await page.goto("/index.html");
    const button = page.locator(
      'button[data-copy-for="generated-world-path-windows"]',
    );
    await expect(button).toBeVisible();

    // WHY: Replace clipboard.writeText with a spy on globalThis so the test can assert keyboard activation invoked it.
    await page.evaluate(() => {
      const w = globalThis as unknown as {
        __copyCalls: string[];
      };
      w.__copyCalls = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: (text: string) => {
            w.__copyCalls.push(text);
            return Promise.resolve();
          },
        },
      });
    });

    await button.focus();
    await page.keyboard.press("Enter");

    await expect
      .poll(
        async () =>
          await page.evaluate(
            () =>
              (globalThis as unknown as { __copyCalls?: string[] }).__copyCalls
                ?.length ?? 0,
          ),
      )
      .toBeGreaterThan(0);
  });
});
