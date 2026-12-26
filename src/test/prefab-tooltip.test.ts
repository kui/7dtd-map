import * as three from "three";
import { TerrainViewerHoverController } from "../index/terrain-viewer/hover-controller.ts";
import { buildPrefabBoxes } from "../index/terrain-viewer/prefab-boxes.ts";
import { PrefabTooltipController } from "../lib/prefab-tooltip.ts";
import type { LabelHandler } from "../lib/label-handler.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLabelHandler, flush } from "./fake-label-handler.ts";

class FakePopover {
  innerHTML = "";
  style = { left: "", top: "" };
  open = false;
  matches() {
    return this.open;
  }
  showPopover() {
    this.open = true;
  }
  hidePopover() {
    this.open = false;
  }
}

beforeEach(() => {
  vi.stubGlobal("addEventListener", () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function setup() {
  const popover = new FakePopover();
  const labels = new FakeLabelHandler();
  const controller = new PrefabTooltipController(
    popover as unknown as HTMLElement,
    labels as unknown as LabelHandler,
    Promise.resolve({}),
    Promise.resolve({ other: "1.0" }),
  );
  return { popover, labels, controller };
}

const HOUSE = { name: "house" };

describe("PrefabTooltipController on a language change", () => {
  it("redraws a shown tooltip at its current anchor", async () => {
    const { popover, labels, controller } = setup();
    labels.load("english", { house: "House" });
    labels.load("german", { house: "Haus" });
    let left = 10;
    await controller.showFor(HOUSE, ["click"], () => ({ left, top: 20 }));
    expect(popover.innerHTML).toContain("House / ");

    left = 30;
    labels.change("german");
    await flush();
    expect(popover.innerHTML).toContain("Haus / ");
    expect(popover.innerHTML).toContain("Set flag");
    expect(popover.style).toEqual({ left: "30px", top: "20px" });
  });

  it("does not show a hidden tooltip", async () => {
    const { popover, labels, controller } = setup();
    labels.load("english", { house: "House" });
    labels.load("german", { house: "Haus" });
    await controller.showFor(HOUSE, [], () => ({ left: 0, top: 0 }));
    controller.hide();

    labels.change("german");
    await flush();
    expect(popover.open).toBe(false);
  });

  it("does not show a tooltip hidden while the labels were loading", async () => {
    const { popover, labels, controller } = setup();
    labels.load("english", { house: "House" });
    await controller.showFor(HOUSE, [], () => ({ left: 0, top: 0 }));
    labels.change("german");
    controller.hide();

    labels.load("german", { house: "Haus" });
    await flush();
    expect(popover.open).toBe(false);
  });

  it("drops labels of a language that is no longer selected", async () => {
    const { popover, labels, controller } = setup();
    labels.change("french");
    const shown = controller.showFor(HOUSE, [], () => ({ left: 0, top: 0 }));
    labels.change("italian");
    labels.load("italian", { house: "Casa" });
    await flush();
    labels.load("french", { house: "Maison" });
    await shown;
    expect(popover.innerHTML).toContain("Casa / ");
  });
});

describe("TerrainViewerHoverController on a language change", () => {
  function hoverBox(controller: PrefabTooltipController) {
    const canvas = Object.assign(new EventTarget(), {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 100,
        height: 100,
      }),
    });
    const camera = new three.PerspectiveCamera();
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld();
    const hover = new TerrainViewerHoverController(
      canvas as unknown as HTMLCanvasElement,
      camera,
      controller,
    );
    hover.setBoxes(
      buildPrefabBoxes(
        [
          {
            prefab: { name: "house", x: 0, y: 0, z: 0, yIsGroundLevel: true },
            centerX: 0,
            centerZ: 0,
            width: 2,
            depth: 2,
            bottomY: -1,
            topY: 1,
            groundY: 0,
            color: new three.Color(),
          },
        ],
        1,
      ),
    );
    canvas.dispatchEvent(
      Object.assign(new Event("pointermove"), { clientX: 50, clientY: 50 }),
    );
    hover.update();
    return { leave: () => canvas.dispatchEvent(new Event("pointerleave")) };
  }

  it("redraws the tooltip of the hovered box", async () => {
    const { popover, labels, controller } = setup();
    labels.load("english", { house: "House" });
    labels.load("german", { house: "Haus" });
    hoverBox(controller);
    await flush();
    expect(popover.innerHTML).toContain("House / ");

    labels.change("german");
    await flush();
    expect(popover.innerHTML).toContain("Haus / ");
    expect(popover.open).toBe(true);
  });

  it("stays hidden after the pointer left the box", async () => {
    const { popover, labels, controller } = setup();
    labels.load("english", { house: "House" });
    labels.load("german", { house: "Haus" });
    const { leave } = hoverBox(controller);
    await flush();
    leave();

    labels.change("german");
    await flush();
    expect(popover.open).toBe(false);
  });
});
