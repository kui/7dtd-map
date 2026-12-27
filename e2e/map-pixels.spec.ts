import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  expect,
  type Page,
  test as base,
  type TestInfo,
} from "@playwright/test";
import { encode } from "fast-png";
import { test } from "./fixtures.ts";

type Rgb = [r: number, g: number, b: number];
type Rgba = [...Rgb, a: number];
type Point = [x: number, y: number];
type LayerName = "biomes" | "splat3" | "splat4" | "radiation";

// WHY: width, height and their halves all differ, so that mixing up the axes moves what is drawn.
const MAP_WIDTH = 640;
const MAP_HEIGHT = 480;
const SCALE = 0.5;
const CANVAS_WIDTH = MAP_WIDTH * SCALE;
const CANVAS_HEIGHT = MAP_HEIGHT * SCALE;

// WHY: lib/map-files.ts recolours splat4 pixels whose green is 255 or blue is 29.
const LAYER_COLORS: Record<LayerName, Rgb> = {
  biomes: [200, 100, 50],
  splat3: [50, 200, 100],
  splat4: [100, 50, 200],
  radiation: [220, 200, 60],
};

/** Each layer starts one band further right, so band N shows layer N on top. */
const LAYERS = Object.keys(LAYER_COLORS) as LayerName[];
const BAND_WIDTH = MAP_WIDTH / LAYERS.length;
const BAND_CENTERS = LAYERS.map((_, i): Point => [
  (i + 0.5) * BAND_WIDTH * SCALE,
  CANVAS_HEIGHT / 2,
]);

// WHY: processing files and drawing run in workers, which a busy machine can hold up for seconds.
const SLOW = { timeout: 15_000 };

const TILE_COLOR: Rgb = [255, 128, 0];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const RED: Rgb = [255, 0, 0];
const CHICK_YELLOW: Rgb = [255, 210, 31];
const BEAK_ORANGE: Rgb = [242, 106, 0];

// WHY: made-up prefabs, so that the pixels do not move when a game update resizes a real one.
const STATIC_TABLES = {
  "prefab-mesh-sizes.json": {
    poi: [120, 40, 10, 0],
    rwg_tile_industrial_x: [150, 150, 10, 0],
    part_driveway_x: [40, 40, 10, 0],
  },
  "prefab-density-scores.json": {
    poi: 1,
    rwg_tile_industrial_x: 1,
    part_driveway_x: 1,
  },
  "district-colors.json": { industrial: "#ff8000" },
};

const PREFABS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<prefabs>
  <decoration type="model" name="poi" position="-300,40,100" rotation="0" />
  <decoration type="model" name="poi" position="220,40,-180" rotation="1" />
  <decoration type="model" name="rwg_tile_industrial_x" position="200,40,-200" rotation="0" />
  <decoration type="model" name="part_driveway_x" position="-100,40,-100" rotation="0" />
  <decoration type="model" name="unknown_size" position="200,40,150" rotation="0" />
</prefabs>`;

/** Canvas rectangles of the two `poi` prefabs above. */
const POI = { left: 10, right: 70, top: 50, bottom: 70 };
const ROTATED_POI = { left: 270, right: 290, top: 150, bottom: 210 };
const TILE_ONLY: Point = [310, 180];
const DRIVEWAY: Point = [120, 160];
const UNKNOWN_SIZE_POI: Point = [260, 45];

const SPAWN_POINTS_XML = `<spawnpoints>
  <spawnpoint position="-200,40.5,-100" rotation="0,51,0" />
  <spawnpoint position="-240,40.5,120" rotation="0,51,0" />
</spawnpoints>`;

/** Canvas pixel of the first spawn point above. The second is on `POI`. */
const SPAWN_POINT: Point = [60, 170];

function flatLayer(name: LayerName, firstBand: number): Uint8Array {
  const data = new Uint8Array(MAP_WIDTH * MAP_HEIGHT * 4);
  for (let i = 0; i < data.length; i += 4) {
    const x = (i / 4) % MAP_WIDTH;
    if (x >= firstBand * BAND_WIDTH) data.set([...LAYER_COLORS[name], 255], i);
  }
  return encode({ width: MAP_WIDTH, height: MAP_HEIGHT, data, channels: 4 });
}

interface MapOptions {
  layers?: LayerName[];
  prefabsXml?: string;
  spawnPointsXml?: string;
  settings?: Record<string, number>;
}

async function openMap(
  page: Page,
  testInfo: TestInfo,
  { layers = LAYERS, prefabsXml, spawnPointsXml, settings = {} }: MapOptions,
) {
  for (const [name, json] of Object.entries(STATIC_TABLES)) {
    await page.route(`**/${name}`, (route) => route.fulfill({ json }));
  }
  const dir = testInfo.outputPath("small-map");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "map_info.xml"),
    `<MapInfo><property name="HeightMapSize" value="${MAP_WIDTH},${MAP_HEIGHT}" /></MapInfo>`,
  );
  for (const name of layers) {
    const file = name.startsWith("splat") ? `${name}_processed` : name;
    await writeFile(
      join(dir, `${file}.png`),
      flatLayer(name, LAYERS.indexOf(name)),
    );
  }
  if (prefabsXml) await writeFile(join(dir, "prefabs.xml"), prefabsXml);
  if (spawnPointsXml) {
    await writeFile(join(dir, "spawnpoints.xml"), spawnPointsXml);
  }

  await page.goto("/index.html");
  await page.locator("summary", { hasText: "Layers" }).click();
  await set(page, {
    scale: SCALE,
    brightness: 100,
    "biomes-alpha": 1,
    "splat3-alpha": 1,
    "splat4-alpha": 1,
    "rad-alpha": 1,
    ...settings,
  });
  await page.locator("#files").setInputFiles(dir);
  await expect(page.locator("#map")).toHaveJSProperty(
    "width",
    CANVAS_WIDTH,
    SLOW,
  );
  await expect(page.locator("#map")).toHaveJSProperty(
    "height",
    CANVAS_HEIGHT,
    SLOW,
  );
  await expect(page.locator("#dialog")).toBeHidden(SLOW);
}

async function set(page: Page, settings: Record<string, number>) {
  for (const [id, value] of Object.entries(settings)) {
    await page.locator(`#${id}`).fill(value.toString());
  }
}

/** Waits until every listed canvas pixel has its colour, within 4 per channel. */
async function expectPixels(page: Page, expected: [Point, Rgb | Rgba][]) {
  const points = expected.map(([point]) => point);
  await expect
    .poll(
      () =>
        page.locator("#map").evaluate((map: HTMLCanvasElement, ps) => {
          // WHY: #map is controlled by a worker, so it has no context of its own to read from.
          const copy = new OffscreenCanvas(map.width, map.height);
          const context = copy.getContext("2d", { willReadFrequently: true });
          context?.drawImage(map, 0, 0);
          return ps.map(([x, y]) => [
            [x, y],
            Array.from(context?.getImageData(x, y, 1, 1).data ?? []),
          ]);
        }, points),
      SLOW,
    )
    .toEqual(
      expected.map(([point, [r, g, b, a = 255]]) => [
        point,
        [r, g, b, a].map((v) => expect.closeTo(v, -1)),
      ]),
    );
}

/** The colour of `top` painted with `alpha` over an opaque `bottom`. */
function mix(top: Rgb, alpha: number, bottom: Rgb): Rgb {
  const channel = (i: 0 | 1 | 2) => top[i] * alpha + bottom[i] * (1 - alpha);
  return [channel(0), channel(1), channel(2)];
}

test.describe("pixels of the 2D map", () => {
  const { biomes, splat3, splat4, radiation } = LAYER_COLORS;
  const [band1, band2, band3, band4] = BAND_CENTERS as [
    Point,
    Point,
    Point,
    Point,
  ];

  test("stacks biomes, splat3, splat4 and radiation in this order", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, {});
    await expectPixels(page, [
      [band1, biomes],
      [band2, splat3],
      [band3, splat4],
      [band4, radiation],
    ]);
  });

  test("applies its own alpha to each layer", async ({ page }, testInfo) => {
    await openMap(page, testInfo, {
      settings: { "splat3-alpha": 0.8, "splat4-alpha": 0.6, "rad-alpha": 0.3 },
    });
    const on2 = mix(splat3, 0.8, biomes);
    const on3 = mix(splat4, 0.6, on2);
    await expectPixels(page, [
      [band1, biomes],
      [band2, on2],
      [band3, on3],
      [band4, mix(radiation, 0.3, on3)],
    ]);

    await set(page, {
      "biomes-alpha": 0.4,
      "splat3-alpha": 0,
      "splat4-alpha": 0,
      "rad-alpha": 0,
    });
    const faint: Rgba = [...biomes, 255 * 0.4];
    await expectPixels(
      page,
      BAND_CENTERS.map((band) => [band, faint]),
    );
  });

  test("dims every layer but radiation with the brightness", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, { settings: { brightness: 50 } });
    await expectPixels(page, [
      [band1, mix(biomes, 0.5, BLACK)],
      [band2, mix(splat3, 0.5, BLACK)],
      [band3, mix(splat4, 0.5, BLACK)],
      [band4, radiation],
    ]);
  });

  // WHY: `base` because the shared fixture fails a test on console errors, and a failed draw logs one.
  base(
    "keeps the map whole after a draw that fails",
    async ({ page }, testInfo) => {
      await openMap(page, testInfo, { settings: { "prefab-sign-size": 60 } });
      const whole = BAND_CENTERS.map((point, i): [Point, Rgb] => [
        point,
        LAYER_COLORS[LAYERS[i] ?? "biomes"],
      ]);
      await expectPixels(page, whole);
      await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const workspace = await root.getDirectoryHandle("workspace");
        const file = await workspace.getFileHandle("biomes.png");
        const writable = await file.createWritable();
        await writable.write("junk");
        await writable.close();
      });

      const failed = page.waitForEvent("console", (message) =>
        message.text().includes("Failed to decode image: biomes.png"),
      );
      await set(page, { brightness: 50 });
      await failed;
      // WHY: only the flag shows that the map was drawn again.
      await set(page, { brightness: 100 });
      const [x, y] = [70, 230];
      await page.locator("#map").click({ position: { x, y } });

      await expectPixels(page, [[[x + 12, y - 42], RED], ...whole]);
    },
  );

  test("draws the outline, border and fill of prefab footprints", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, {
      prefabsXml: PREFABS_XML,
      settings: { "prefab-sign-alpha": 0 },
    });
    // WHY: the rotated footprint lies on the radiation band, which must not cover it.
    await expectPixels(page, [
      ...footprintPixels(POI, WHITE, BLACK, biomes),
      ...footprintPixels(ROTATED_POI, TILE_COLOR, radiation, radiation),
      [TILE_ONLY, radiation],
      [DRIVEWAY, splat3],
    ]);

    await set(page, { brightness: 50, "prefab-footprint-alpha": 0.4 });
    const dimmed = mix(TILE_COLOR, 0.5, BLACK);
    await expectPixels(page, [
      [center(ROTATED_POI), mix(dimmed, 0.5 * 0.4, radiation)],
      [TILE_ONLY, radiation],
    ]);
  });

  test("stamps a sign on the centre of each listed prefab", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, {
      layers: ["biomes"],
      prefabsXml: PREFABS_XML,
      settings: {
        brightness: 50,
        "prefab-footprint-alpha": 0,
        "prefab-sign-size": 40,
      },
    });
    const dimmed = mix(biomes, 0.5, BLACK);
    const [x, y] = center(POI);
    // WHY: the crossing of the glyph is off its own centre, and the last point is red only when that is corrected.
    const signs: Point[] = [
      [x, y],
      center(ROTATED_POI),
      UNKNOWN_SIZE_POI,
      [x, y + 6],
    ];
    // WHY: points a sign would cover if the prefab's size or rotation were ignored.
    const unsigned: Point[] = [
      [POI.left, POI.bottom],
      [ROTATED_POI.left, ROTATED_POI.bottom],
      [ROTATED_POI.left + 30, ROTATED_POI.bottom - 10],
      TILE_ONLY,
      DRIVEWAY,
    ];
    const background = unsigned.map((p): [Point, Rgb] => [p, dimmed]);
    await expectPixels(page, [
      ...signs.map((p): [Point, Rgb] => [p, RED]),
      [[x - 2, y + 8], WHITE],
      [[x - 2, y + 11], BLACK],
      ...background,
    ]);

    await set(page, { "prefab-sign-alpha": 0.4 });
    await expectPixels(page, [
      ...signs.map((p): [Point, Rgb] => [p, mix(RED, 0.4, dimmed)]),
      ...background,
    ]);

    await set(page, { "prefab-sign-alpha": 0 });
    await expectPixels(
      page,
      [...signs, ...unsigned].map((p) => [p, dimmed]),
    );
  });

  /** One pixel in each part of a chick drawn 40 pixels large on `[x, y]`. */
  const chickPixels = ([x, y]: Point): [Point, Rgb][] => [
    [[x, y - 15], CHICK_YELLOW],
    [[x, y - 7], BEAK_ORANGE],
    [[x + 6, y - 10], BLACK],
    [[x - 7, y - 10], BLACK],
    [[x, y + 10], WHITE],
    [[x, y + 20], BLACK],
  ];
  /** Just outside of that chick, on a map that shows only its biomes layer. */
  const aroundChick = ([x, y]: Point): [Point, Rgb][] => [
    [[x + 26, y], biomes],
    [[x - 27, y], biomes],
    [[x, y + 24], biomes],
    [[x, y - 25], biomes],
  ];
  const noChick = (point: Point): [Point, Rgb][] =>
    chickPixels(point).map(([p]) => [p, biomes]);

  test("draws spawn points above the signs, in one size at every scale", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, {
      layers: ["biomes"],
      prefabsXml: PREFABS_XML,
      spawnPointsXml: SPAWN_POINTS_XML,
      settings: { "prefab-footprint-alpha": 0, "prefab-sign-size": 40 },
    });
    await expectPixels(page, [...noChick(SPAWN_POINT), [center(POI), RED]]);

    await set(page, { "spawn-point-alpha": 1 });
    await expectPixels(page, [
      ...chickPixels(SPAWN_POINT),
      ...aroundChick(SPAWN_POINT),
      ...chickPixels(center(POI)),
    ]);

    await set(page, { "spawn-point-alpha": 0.4 });
    await expectPixels(
      page,
      chickPixels(SPAWN_POINT).map(([p, color]) => [
        p,
        mix(color, 0.4, biomes),
      ]),
    );

    await set(page, { "spawn-point-alpha": 1, scale: 1 });
    const [x, y] = SPAWN_POINT;
    await expectPixels(page, [
      ...chickPixels([x * 2, y * 2]),
      ...aroundChick([x * 2, y * 2]),
    ]);
  });

  test("sizes spawn points with the sign size", async ({ page }, testInfo) => {
    await openMap(page, testInfo, {
      layers: ["biomes"],
      spawnPointsXml: SPAWN_POINTS_XML,
      settings: { "spawn-point-alpha": 1, "prefab-sign-size": 20 },
    });
    const [x, y] = SPAWN_POINT;
    await expectPixels(page, [
      [[x, y + 5], WHITE],
      [[x, y + 13], biomes],
    ]);
  });

  test("keeps spawn points over a reload until the map is unloaded", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, {
      layers: ["biomes"],
      spawnPointsXml: SPAWN_POINTS_XML,
      settings: { "spawn-point-alpha": 1, "prefab-sign-size": 40 },
    });
    await expectPixels(page, chickPixels(SPAWN_POINT));

    await page.reload();
    const map = page.locator("#map");
    await expect(map).toHaveJSProperty("width", CANVAS_WIDTH, SLOW);
    await expectPixels(page, chickPixels(SPAWN_POINT));

    await page.locator("#clear-map").click();
    await expect(map).toHaveJSProperty("width", 1, SLOW);
    const dir = testInfo.outputPath("small-map");
    await rm(join(dir, "spawnpoints.xml"));
    await page.locator("#files").setInputFiles(dir);
    await expect(map).toHaveJSProperty("width", CANVAS_WIDTH, SLOW);
    await expect(page.locator("#dialog")).toBeHidden(SLOW);
    await expectPixels(page, noChick(SPAWN_POINT));
  });

  test("sets the spawn point alpha to 0 when the display settings are reset", async ({
    page,
  }) => {
    await page.goto("/index.html");
    await page.locator("summary", { hasText: "Layers" }).click();
    await set(page, { "spawn-point-alpha": 1 });
    await page.locator("#reset-remembered").click();
    await expect(page.locator("#spawn-point-alpha")).toHaveValue("0");
  });

  test("plants the flag with the foot of its pole on the clicked point", async ({
    page,
  }, testInfo) => {
    await openMap(page, testInfo, {
      layers: ["biomes"],
      prefabsXml: PREFABS_XML,
      settings: {
        brightness: 50,
        "prefab-footprint-alpha": 0,
        "prefab-sign-size": 60,
      },
    });
    const dimmed = mix(biomes, 0.5, BLACK);
    const [x, y] = [70, 160];
    // WHY: inside the cloth, which flies up and to the right of the pole.
    const cloth: Point = [x + 12, y - 42];
    // WHY: the red of the pole is 2 pixels wide, and only this column is free of anti-aliasing.
    const pole: Point = [x - 1, y - 12];
    const around: Point[] = [
      [x - 12, y - 42],
      [x + 12, y + 42],
      [x + 12, y - 12],
      [x, y + 8],
    ];
    const background = around.map((p): [Point, Rgb] => [p, dimmed]);

    await page.locator("#map").click({ position: { x, y } });
    await expectPixels(page, [[cloth, RED], [pole, RED], ...background]);

    await set(page, { "prefab-sign-alpha": 0.4 });
    await expectPixels(page, [
      [center(POI), mix(RED, 0.4, dimmed)],
      [cloth, RED],
      [pole, RED],
      ...background,
    ]);

    await page.locator("#reset-mark").click();
    await expectPixels(page, [[cloth, dimmed], [pole, dimmed], ...background]);
  });
});

function center({ left, right, top, bottom }: typeof POI): Point {
  return [(left + right) / 2, (top + bottom) / 2];
}

function footprintPixels(
  rect: typeof POI,
  color: Rgb,
  outline: Rgb,
  background: Rgb,
): [Point, Rgb][] {
  const { left, right, top, bottom } = rect;
  const [x, y] = center(rect);
  return [
    [[x, y], mix(color, 0.5, background)],
    [[left + 1, y], color],
    [[right - 2, y], color],
    [[x, top + 1], color],
    [[x, bottom - 2], color],
    [[left - 1, y], outline],
    [[right, y], outline],
    [[x, top - 1], outline],
    [[x, bottom], outline],
    [[left - 4, y], background],
    [[right + 3, y], background],
    [[x, top - 4], background],
    [[x, bottom + 3], background],
  ];
}
