import { afterEach, beforeEach, expect, test, vi } from "vitest";
import MapRenderer from "../worker/lib/map-renderer.ts";
import type { GlyphMarker, Prefab } from "../types/7dtdmap.ts";

type RectArgs = [x: number, y: number, width: number, height: number];

interface Draw {
  op: "fill" | "stroke";
  color: string;
  lineWidth: number;
  rects: RectArgs[];
}

let draws: Draw[];

class FakePath2D {
  rects: RectArgs[] = [];
  rect(...args: RectArgs) {
    this.rects.push(args);
  }
}

class FakeContext {
  fillStyle = "";
  strokeStyle = "";
  lineWidth = 1;
  fill({ rects }: FakePath2D) {
    const { fillStyle: color, lineWidth } = this;
    draws.push({ op: "fill", color, lineWidth, rects });
  }
  stroke({ rects }: FakePath2D) {
    const { strokeStyle: color, lineWidth } = this;
    draws.push({ op: "stroke", color, lineWidth, rects });
  }
  save() {}
  restore() {}
  scale() {}
  clearRect() {}
  drawImage() {}
}

class FakeOffscreenCanvas {
  #context = new FakeContext();
  width: number;
  height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return this.#context;
  }
}

/** Only the IHDR fields the renderer reads. */
function pngHeader(size: number): Blob {
  const view = new DataView(new ArrayBuffer(24));
  view.setUint32(16, size);
  view.setUint32(20, size);
  return new Blob([view.buffer]);
}

function prefab(name: string, x: number, z: number): Prefab {
  return { name, x, y: 0, z, yIsGroundLevel: true };
}

beforeEach(() => {
  draws = [];
  const file = pngHeader(1000);
  const dir = {
    getDirectoryHandle: () => Promise.resolve(dir),
    getFileHandle: () => Promise.resolve({ getFile: () => file }),
  };
  vi.stubGlobal("navigator", {
    storage: { getDirectory: () => Promise.resolve(dir) },
  });
  vi.stubGlobal("Path2D", FakePath2D);
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  vi.stubGlobal("createImageBitmap", () =>
    Promise.resolve({ close: () => {} }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

test("outlines all white footprints in one stroke beneath every fill", async () => {
  const marker: GlyphMarker = { d: "", anchor: { x: 0, y: 0 } };
  const renderer = new MapRenderer(
    new OffscreenCanvas(1, 1),
    marker,
    marker,
    { layers: [], anchor: { x: 0, y: 0 } },
    () =>
      Promise.resolve({ cabin: [20, 30, 10, 0], trader_joe: [40, 40, 10, 0] }),
    () => Promise.resolve({ cabin: 1, trader_joe: 1 }),
    () => Promise.resolve({}),
  );
  renderer.scale = 0.5;
  renderer.prefabSignAlpha = 0;
  renderer.allPrefabs = [
    prefab("cabin", 100, 200),
    prefab("trader_joe", 0, 0),
    prefab("cabin", -100, -200),
  ];

  await renderer.update();

  // WHY: the 1000-block map puts the origin at (500, 500); each rect is the footprint grown by half the 2-block line on every side.
  expect(draws.filter((d) => d.color === "#000000")).toEqual([
    {
      op: "stroke",
      color: "#000000",
      lineWidth: 2,
      rects: [
        [599, 269, 22, 32],
        [399, 669, 22, 32],
      ],
    },
  ]);
  expect(draws.map((d) => d.op)).toEqual([
    "stroke",
    "fill",
    "fill",
    "stroke",
    "stroke",
  ]);
});

test("fills a footprint with its district colour at half opacity", async () => {
  const marker: GlyphMarker = { d: "", anchor: { x: 0, y: 0 } };
  const renderer = new MapRenderer(
    new OffscreenCanvas(1, 1),
    marker,
    marker,
    { layers: [], anchor: { x: 0, y: 0 } },
    () => Promise.resolve({ cabin: [20, 30, 10, 0] }),
    () => Promise.resolve({ cabin: 1 }),
    () => Promise.resolve({ commercial: "#0a80ff" }),
  );
  renderer.prefabSignAlpha = 0;
  renderer.allPrefabs = [
    prefab("rwg_tile_commercial_01", 0, 0),
    prefab("cabin", 10, 10),
  ];

  await renderer.update();

  expect(
    draws.filter((d) => d.rects.length > 0).map(({ op, color }) => [op, color]),
  ).toEqual([
    ["fill", "rgba(10, 128, 255, 0.5)"],
    ["stroke", "#0a80ff"],
  ]);
});
