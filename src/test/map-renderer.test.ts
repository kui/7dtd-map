import { afterEach, beforeEach, expect, test, vi } from "vitest";
import MapRenderer from "../worker/lib/map-renderer.ts";
import { withWorkspaceLock } from "../lib/storage.ts";
import type { GlyphMarker, Prefab } from "../types/7dtdmap.ts";

type RectArgs = [x: number, y: number, width: number, height: number];

interface Draw {
  op: "fill" | "stroke";
  color: string;
  lineWidth: number;
  rects: RectArgs[];
}

let draws: Draw[];
/** The content of every map image in the workspace, or null if there is none. */
let stored: Blob | null;
let decode: (file: Blob) => Promise<unknown>;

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
  filter = "none";
  globalAlpha = 1;
  #scale = [1, 1];
  #saved: { filter: string; globalAlpha: number; scale: number[] }[] = [];
  /** The bitmaps that are visible on the canvas. */
  images: unknown[] = [];
  /** The bitmaps and rects on the canvas, with the settings that drew them. */
  painted: object[] = [];
  /** Where other canvases were stamped on this one. */
  stamps: [x: number, y: number][] = [];
  #paint(what: object) {
    const { filter, globalAlpha } = this;
    this.painted.push({ ...what, filter, globalAlpha, scale: this.#scale });
  }
  fill({ rects }: FakePath2D) {
    const { fillStyle: color, lineWidth } = this;
    draws.push({ op: "fill", color, lineWidth, rects });
    this.#paint({ op: "fill", color, rects });
  }
  stroke({ rects }: FakePath2D) {
    const { strokeStyle: color, lineWidth } = this;
    draws.push({ op: "stroke", color, lineWidth, rects });
    this.#paint({ op: "stroke", color, lineWidth, rects });
  }
  save() {
    const { filter, globalAlpha } = this;
    this.#saved.push({ filter, globalAlpha, scale: this.#scale });
  }
  restore() {
    const { scale, ...state } = this.#saved.pop() ?? { scale: [1, 1] };
    this.#scale = scale;
    Object.assign(this, state);
  }
  scale(x: number, y: number) {
    const [sx = 1, sy = 1] = this.#scale;
    this.#scale = [sx * x, sy * y];
  }
  translate() {}
  resetTransform() {
    this.#scale = [1, 1];
  }
  clearRect() {}
  drawImage(image: unknown, x: number, y: number) {
    if (image instanceof FakeOffscreenCanvas) {
      const { images, painted } = image.getContext();
      this.images.push(...images);
      this.painted.push(...painted);
      this.stamps.push([x, y]);
    } else {
      this.images.push(image);
      this.#paint({ op: "image" });
    }
  }
  clear() {
    this.images = [];
    this.painted = [];
    this.stamps = [];
  }
}

class FakeOffscreenCanvas {
  #context = new FakeContext();
  #width: number;
  height: number;
  constructor(width: number, height: number) {
    this.#width = width;
    this.height = height;
  }
  get width() {
    return this.#width;
  }
  /** Like a real canvas, loses its content even if the size stays the same. */
  set width(value: number) {
    this.#width = value;
    this.#context.clear();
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
  stored = pngHeader(1000);
  decode = () => Promise.resolve({ close: () => {} });
  const dir = {
    getDirectoryHandle: () => Promise.resolve(dir),
    getFileHandle: () =>
      stored
        ? Promise.resolve({ getFile: () => Promise.resolve(stored) })
        : Promise.reject(new DOMException("not found", "NotFoundError")),
  };
  vi.stubGlobal("navigator", {
    locks: navigator.locks,
    storage: { getDirectory: () => Promise.resolve(dir) },
  });
  vi.stubGlobal("Path2D", FakePath2D);
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  vi.stubGlobal("createImageBitmap", (file: Blob) => decode(file));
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
    { layers: [] },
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
    { layers: [] },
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

function plainRenderer(fetchMeshSizes = () => Promise.resolve({})) {
  const marker: GlyphMarker = { d: "", anchor: { x: 0, y: 0 } };
  const canvas = new FakeOffscreenCanvas(300, 150);
  const renderer = new MapRenderer(
    canvas as unknown as OffscreenCanvas,
    marker,
    marker,
    { layers: [] },
    fetchMeshSizes,
    () => Promise.resolve({}),
    () => Promise.resolve({}),
  );
  renderer.scale = 1;
  renderer.prefabSignAlpha = 0;
  return { renderer, canvas };
}

test("reads the size and the pixels of the same map if a load starts in between", async () => {
  const { renderer, canvas } = plainRenderer();
  const oldMap = pngHeader(1000);
  const newMap = pngHeader(500);
  let load: Promise<void> | undefined;
  const slice = oldMap.slice.bind(oldMap);
  oldMap.slice = (...args) => {
    load ??= withWorkspaceLock("exclusive", () => {
      stored = newMap;
      return Promise.resolve();
    });
    return slice(...args);
  };
  stored = oldMap;
  const decoded: Blob[] = [];
  decode = async (file) => {
    // WHY: gives the load time to replace the files if nothing holds it up.
    await new Promise((resolve) => setTimeout(resolve, 20));
    decoded.push(file);
    expect(stored).toBe(oldMap);
    return { close: () => {} };
  };

  await renderer.update();
  await load;

  expect(decoded).toEqual([oldMap, oldMap, oldMap, oldMap]);
  expect(canvas.width).toBe(1000);
  expect(stored).toBe(newMap);
});

test("draws while another tab draws", async () => {
  const { renderer, canvas } = plainRenderer();

  await withWorkspaceLock("shared", () => renderer.update());

  expect(canvas.width).toBe(1000);
});

test("does not hold up a load while the static tables are fetched", async () => {
  const response = Promise.withResolvers<Record<string, never>>();
  const requested = Promise.withResolvers<undefined>();
  const { renderer, canvas } = plainRenderer(() => {
    requested.resolve(undefined);
    return response.promise;
  });

  const update = renderer.update();
  await requested.promise;
  await withWorkspaceLock("exclusive", () => {
    stored = pngHeader(500);
    return Promise.resolve();
  });
  response.resolve({});
  await update;

  expect(canvas.width).toBe(500);
});

test("blanks the canvas of a removed map even if a static table fails", async () => {
  const { renderer, canvas } = plainRenderer(() =>
    Promise.reject(new Error("offline")),
  );
  await expect(renderer.update()).rejects.toThrow("offline");
  expect(canvas.width).toBe(300);

  stored = null;
  renderer.invalidate = [
    "biomes.png",
    "splat3.png",
    "splat4.png",
    "radiation.png",
  ];
  await renderer.update();

  expect([canvas.width, canvas.height]).toEqual([1, 1]);
});

test("draws the earlier composite after a draw that failed to decode", async () => {
  const { renderer, canvas } = plainRenderer();
  await renderer.update();
  const drawn = [...canvas.getContext().images];
  expect(drawn).toHaveLength(4);

  decode = () => Promise.reject(new Error("broken image"));
  renderer.brightness = "50%";
  await expect(renderer.update()).rejects.toThrow("Failed to decode image");
  expect(canvas.getContext().images).toEqual(drawn);
  renderer.brightness = "100%";
  await renderer.update();

  expect(canvas.getContext().images).toEqual(drawn);
});

/** A renderer that draws every kind of layer and overlay. */
function fullRenderer(change: Partial<MapRenderer> = {}) {
  const marker: GlyphMarker = { d: "", anchor: { x: 0, y: 0 } };
  const canvas = new FakeOffscreenCanvas(300, 150);
  const renderer = new MapRenderer(
    canvas as unknown as OffscreenCanvas,
    marker,
    marker,
    { layers: [] },
    () => Promise.resolve({ cabin: [20, 30, 10, 0] }),
    () => Promise.resolve({ cabin: 1 }),
    () => Promise.resolve({ commercial: "#0a80ff" }),
  );
  Object.assign(renderer, {
    scale: 1,
    biomesAlpha: 0.9,
    splat3Alpha: 0.8,
    splat4Alpha: 0.7,
    radAlpha: 0.6,
    prefabFootprintAlpha: 0.5,
    spawnPointAlpha: 1,
    allPrefabs: [
      prefab("rwg_tile_commercial_01", 0, 0),
      prefab("cabin", 10, 10),
      prefab("cabin", -400, -400),
    ],
    filteredPrefabs: [prefab("cabin", 10, 10)],
    spawnPoints: [{ x: 100, z: 100 }],
    markerCoords: { x: 200, z: 200 },
    ...change,
  });
  const draw = async () => {
    await renderer.update();
    const { painted, stamps } = canvas.getContext();
    return { width: canvas.width, height: canvas.height, painted, stamps };
  };
  return { renderer, draw };
}

test.each<Partial<MapRenderer>>([
  { brightness: "50%" },
  { scale: 0.1 },
  // WHY: too small a change to resize the canvas.
  { scale: 0.9999 },
  { biomesAlpha: 0 },
  { splat3Alpha: 0 },
  { splat4Alpha: 0 },
  { radAlpha: 0 },
  { prefabFootprintAlpha: 0 },
  { allPrefabs: [prefab("cabin", 10, 10)] },
])(
  "draws %o, set during a draw, only from the next draw on",
  async (change) => {
    const before = await fullRenderer().draw();
    const after = await fullRenderer(change).draw();
    expect(after).not.toEqual(before);

    const { renderer, draw } = fullRenderer();
    const original = Object.fromEntries(
      Object.keys(change).map((k) => [k, renderer[k as keyof MapRenderer]]),
    );
    const changeDuringDecode = () => {
      decode = () => {
        Object.assign(renderer, change);
        return Promise.resolve({ close: () => {} });
      };
      renderer.invalidate = ["biomes.png"];
    };

    changeDuringDecode();
    expect(await draw()).toEqual(before);
    Object.assign(renderer, original);
    expect(await draw()).toEqual(before);

    changeDuringDecode();
    expect(await draw()).toEqual(before);
    expect(await draw()).toEqual(after);
  },
);
