import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DtmHandler } from "../index/dtm-handler.ts";
import type { MapHighlight } from "../index/map-highlight.ts";
import { PrefabHighlightHandler } from "../index/prefab-highlight-handler.ts";
import type { PrefabsHandler } from "../index/prefabs-handler.ts";

class FakeNode {}
class FakeElement extends FakeNode {}
class FakeRow extends FakeElement {
  dataset: Record<string, string>;
  constructor(x: number) {
    super();
    this.dataset = { name: "house", x: x.toString(), z: "0" };
  }
  closest() {
    return this;
  }
  contains(other: unknown) {
    return other === this;
  }
}

type MapSize = Awaited<ReturnType<DtmHandler["size"]>>;
const MAP_SIZE = { width: 1000, height: 1000 } as MapSize;

function setup() {
  const listeners = new Map<string, (event: object) => void>();
  const list = {
    addEventListener: (type: string, fn: (event: object) => void) => {
      listeners.set(type, fn);
    },
  };
  const sizeRequests: ((size: MapSize) => void)[] = [];
  const dtmHandler = {
    size: () => new Promise<MapSize>((resolve) => sizeRequests.push(resolve)),
  };
  let changeFilter = () => {};
  const prefabsHandler = {
    addFilterHeaderListener: (fn: (m: never) => unknown) => {
      changeFilter = () => fn(undefined as never);
    },
  };
  const show = vi.fn<MapHighlight["show"]>();
  const hide = vi.fn<MapHighlight["hide"]>();
  new PrefabHighlightHandler(
    {
      list: list as unknown as HTMLElement,
      canvas: { width: 1000, height: 1000 } as HTMLCanvasElement,
    },
    dtmHandler as unknown as DtmHandler,
    prefabsHandler as unknown as PrefabsHandler,
    Promise.resolve({}),
    { show, hide } as unknown as MapHighlight,
  );
  return {
    show,
    hide,
    hover: (row: FakeRow) => listeners.get("mouseover")?.({ target: row }),
    leave: () => listeners.get("mouseout")?.({ relatedTarget: null }),
    changeFilter: () => {
      changeFilter();
    },
    resolveSize: async (request: number, size: MapSize = MAP_SIZE) => {
      sizeRequests[request](size);
      // WHY: lets the handler run through its awaits.
      await new Promise((resolve) => setTimeout(resolve));
    },
  };
}

/** Left edge of the highlight of a row at `x`, without a known mesh size. */
const leftOf = (x: number) => x + 500;

describe("PrefabHighlightHandler while a row waits for the map size", () => {
  beforeEach(() => {
    vi.stubGlobal("Node", FakeNode);
    vi.stubGlobal("Element", FakeElement);
    vi.stubGlobal("HTMLElement", FakeElement);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the highlight of the row the hover moved on to", async () => {
    const { show, hover, resolveSize } = setup();
    hover(new FakeRow(10));
    hover(new FakeRow(20));

    await resolveSize(1);
    await resolveSize(0);

    expect(show.mock.calls.map(([r]) => r.left)).toEqual([leftOf(20)]);
  });

  it("does not hide that highlight when the earlier row has none", async () => {
    const { show, hide, hover, resolveSize } = setup();
    hover(new FakeRow(10));
    hover(new FakeRow(20));

    await resolveSize(1);
    await resolveSize(0, null);

    expect(show).toHaveBeenCalledOnce();
    expect(hide).not.toHaveBeenCalled();
  });

  it("shows nothing after the pointer left the row", async () => {
    const { show, hover, leave, resolveSize } = setup();
    hover(new FakeRow(10));
    leave();

    await resolveSize(0);

    expect(show).not.toHaveBeenCalled();
  });

  it("shows nothing after the filter changed", async () => {
    const { show, hover, changeFilter, resolveSize } = setup();
    hover(new FakeRow(10));
    changeFilter();

    await resolveSize(0);

    expect(show).not.toHaveBeenCalled();
  });
});
