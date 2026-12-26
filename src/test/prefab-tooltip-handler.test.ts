import { CursorStore } from "../index/cursor-store.ts";
import type { DtmHandler } from "../index/dtm-handler.ts";
import { PrefabTooltipHandler } from "../index/prefab-tooltip-handler.ts";
import type { PrefabsHandler } from "../index/prefabs-handler.ts";
import type { PrefabHitIndex } from "../lib/prefab-hit-index.ts";
import { CURSOR_OFFSET } from "../lib/prefab-tooltip.ts";
import type { PrefabTooltipController } from "../lib/prefab-tooltip.ts";
import { gameCoords } from "../lib/utils.ts";
import { describe, expect, it, vi } from "vitest";
import { useFakeTime } from "./fake-time.ts";

function setup() {
  const store = new CursorStore();
  const prefabsHandler: Pick<PrefabsHandler, "addPrefabHitIndexListener"> = {
    addPrefabHitIndexListener: (fn) => {
      const find = () => ({ name: "house", x: 0, z: 0 });
      fn({ index: { find } as unknown as PrefabHitIndex });
    },
  };
  const dtmHandler: Pick<DtmHandler, "addListener" | "size"> = {
    addListener: () => {},
    size: () => Promise.resolve(null),
  };
  const controller = {
    showFor: vi.fn<PrefabTooltipController["showFor"]>(() => Promise.resolve()),
    hide: vi.fn<PrefabTooltipController["hide"]>(),
  };
  new PrefabTooltipHandler(
    { canvas: new EventTarget() as HTMLCanvasElement },
    store,
    prefabsHandler as PrefabsHandler,
    dtmHandler as DtmHandler,
    Promise.resolve({}),
    controller as unknown as PrefabTooltipController,
  );
  return { store, controller };
}

describe("PrefabTooltipHandler", () => {
  it("anchors beside the cursor while the map size is unknown", async () => {
    using time = useFakeTime(0);
    const { store, controller } = setup();

    await store.set({
      coords: gameCoords({ x: 1, z: 2 }),
      clientPoint: { x: 300, y: 400 },
    });
    await time.tickAsync(10);

    expect(controller.showFor).toHaveBeenCalledOnce();
    const anchor = controller.showFor.mock.calls[0][2];
    expect(anchor()).toEqual({
      left: 300 + CURSOR_OFFSET,
      top: 400 + CURSOR_OFFSET,
    });
  });

  it("hides when the cursor has no game coords", async () => {
    using time = useFakeTime(0);
    const { store, controller } = setup();

    await store.set({ coords: null, clientPoint: { x: 300, y: 400 } });
    await time.tickAsync(10);

    expect(controller.hide).toHaveBeenCalledOnce();
    expect(controller.showFor).not.toHaveBeenCalled();
  });

  it("hides when the cursor leaves while the labels are loading", async () => {
    using time = useFakeTime(0);
    const { store, controller } = setup();
    controller.showFor.mockReturnValue(new Promise(() => {}));

    await store.set({
      coords: gameCoords({ x: 1, z: 2 }),
      clientPoint: { x: 300, y: 400 },
    });
    await time.tickAsync(10);
    expect(controller.showFor).toHaveBeenCalledOnce();

    await store.set({ coords: null, clientPoint: null });
    await time.tickAsync(50);
    expect(controller.hide).toHaveBeenCalledOnce();
  });
});
