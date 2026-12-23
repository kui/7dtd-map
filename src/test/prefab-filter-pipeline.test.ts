import type {
  BlockPrefabCounts,
  GameCoords,
  HighlightedPrefab,
  Prefab,
  PrefabAddedVersions,
  PrefabDifficulties,
  PrefabMeshSizes,
} from "../types/7dtdmap.ts";
import {
  CHUNK_SIZE,
  MATCHED_BLOCKS_LIMIT,
  PrefabFilter,
} from "../worker/lib/prefab-filter.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stubs globalThis.fetch (which LabelHolder.fetchJson hits with URLs like
 * `${baseUrl}/${language}/{prefabs|blocks|shapes}.json`) so PrefabFilter
 * can run end-to-end without touching the network.
 */
function stubFetch(map: Record<string, unknown>) {
  return vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const key = Object.keys(map).find((k) => url.endsWith(k));
    if (!key) {
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    }
    return Promise.resolve(
      new Response(JSON.stringify(map[key]), {
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

function build(
  blockCounts: BlockPrefabCounts = {},
  meshSizes: PrefabMeshSizes = {},
  difficulties: PrefabDifficulties = {},
  addedVersions: PrefabAddedVersions = { unrelated_prefab: "0.0" },
): PrefabFilter {
  return new PrefabFilter(
    "/labels",
    ["en"],
    () => Promise.resolve(blockCounts),
    () => Promise.resolve(meshSizes),
    () => Promise.resolve(difficulties),
    () => Promise.resolve(addedVersions),
  );
}

interface Captured {
  prefabs: HighlightedPrefab[];
  status: string;
  total: number;
  headers: number;
}

const fetchStubs: { mockRestore: () => void }[] = [];

describe("PrefabFilter", () => {
  beforeEach(() => {
    fetchStubs.push(
      stubFetch({
        "english/prefabs.json": { house_01: "House", trader_01: "Trader" },
        "english/blocks.json": { stone: "Stone", wood: "Wood" },
        "english/shapes.json": {},
      }),
    );
  });
  afterEach(() => {
    while (fetchStubs.length) fetchStubs.pop()?.mockRestore();
  });

  const prefabs: Prefab[] = [
    { name: "aaa_test_01", x: 0, y: 0, z: 0, yIsGroundLevel: false },
    { name: "house_01", x: 100, y: 0, z: 0, yIsGroundLevel: false },
    { name: "trader_01", x: 0, y: 0, z: 200, yIsGroundLevel: false },
    { name: "skyscraper_01", x: 500, y: 0, z: 500, yIsGroundLevel: false },
  ];
  const difficulties: PrefabDifficulties = {
    aaa_test_01: 0,
    house_01: 1,
    trader_01: 3,
    skyscraper_01: 5,
  };

  function capture(f: PrefabFilter): Captured {
    const slot: Captured = { prefabs: [], status: "", total: 0, headers: 0 };
    f.addListener((m) => {
      if (m.type === "header") {
        slot.headers++;
        slot.status = m.status;
        slot.total = m.total;
        slot.prefabs = [];
      } else {
        slot.prefabs.push(...m.prefabs);
      }
    });
    return slot;
  }

  /**
   * Waits until the whole run has been received. Chunks stream in on
   * detached macrotasks after the header resolves updateImmediately, so a
   * plain `await updateImmediately()` returns before the body arrives.
   */
  async function settle(f: PrefabFilter, slot: Captured): Promise<void> {
    await f.updateImmediately();
    while (slot.prefabs.length < slot.total) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  it("excludes prefabs that match preExcludes patterns", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = ["^aaa_"];
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).not.toContain("aaa_test_01");
    expect(slot.prefabs.length).toBe(3);
  });

  it("filters by difficulty range", async () => {
    const f = build({}, {}, difficulties);
    f.all = prefabs;
    f.preExcludes = [];
    f.difficulty = { start: 2, end: 4 };
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).toEqual(["trader_01"]);
  });

  it("status reports 'All N prefabs' when filters are inactive", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = [];
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toBe(`All ${prefabs.length.toString()} prefabs`);
  });

  it("filters to prefabs added in the latest version when onlyNew is set", async () => {
    const f = build({}, {}, {}, { house_01: "2.0", trader_01: "1.0" });
    f.all = prefabs;
    f.preExcludes = [];
    f.onlyNew = true;
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).toEqual(["house_01"]);
  });

  it("status does not report 'All N prefabs' when onlyNew is set", async () => {
    const f = build({}, {}, {}, { house_01: "2.0", trader_01: "1.0" });
    f.all = prefabs;
    f.preExcludes = [];
    f.onlyNew = true;
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toBe("1 prefabs matched");
  });

  it("reports invalid prefab name pattern without throwing", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = [];
    f.prefabFilterRegexp = "(unbalanced";
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toBe("Invalid prefab name pattern");
    expect(slot.prefabs).toEqual([]);
  });

  it("reports invalid block name pattern without throwing", async () => {
    const f = build({ stone: { house_01: 5 } });
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "[unbalanced";
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toBe("Invalid block name pattern");
    expect(slot.prefabs).toEqual([]);
  });

  it("reports both invalid patterns together", async () => {
    const f = build({ stone: { house_01: 5 } });
    f.all = prefabs;
    f.preExcludes = [];
    f.prefabFilterRegexp = "(unbalanced";
    f.blockFilterRegexp = "[unbalanced";
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toBe("Invalid prefab name and block name patterns");
    expect(slot.prefabs).toEqual([]);
  });

  it("recovers when invalid prefab pattern is corrected", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = [];
    f.prefabFilterRegexp = "(unbalanced";
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toBe("Invalid prefab name pattern");

    f.prefabFilterRegexp = "house";
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).toContain("house_01");
    expect(slot.status).not.toContain("Invalid");
  });

  it("skips invalid preExcludes patterns without throwing", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = ["(unbalanced", "^aaa_"];
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).not.toContain("aaa_test_01");
  });

  it("re-runs filter when language changes", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = [];
    f.prefabFilterRegexp = "house";
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).toContain("house_01");

    while (fetchStubs.length) fetchStubs.pop()?.mockRestore();
    fetchStubs.push(
      stubFetch({
        "japanese/prefabs.json": { house_01: "家", trader_01: "商人" },
        "japanese/blocks.json": {},
        "japanese/shapes.json": {},
        "english/prefabs.json": { house_01: "House", trader_01: "Trader" },
        "english/blocks.json": {},
        "english/shapes.json": {},
      }),
    );
    f.language = "japanese";
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).toContain("house_01");
  });

  it("filters by block name", async () => {
    const f = build({ stone: { house_01: 5 }, wood: { trader_01: 3 } });
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "stone";
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.prefabs.map((p) => p.name)).toEqual(["house_01"]);
    expect(slot.prefabs[0].matchedBlockCount).toBe(5);
  });

  it("filters out prefabs below minMatchedBlockCount", async () => {
    const f = build({
      crate: { house_01: 5, trader_01: 3 },
      barrel: { house_01: 2, skyscraper_01: 10 },
    });
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "crate|barrel";
    f.minMatchedBlockCount = 6;
    const slot = capture(f);
    await settle(f, slot);
    const names = slot.prefabs.map((p) => p.name);
    expect(names).toContain("house_01");
    expect(names).toContain("skyscraper_01");
    expect(names).not.toContain("trader_01");
  });

  it("status includes minMatchedBlockCount when active", async () => {
    const f = build({ stone: { house_01: 5 } });
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "stone";
    f.minMatchedBlockCount = 2;
    const slot = capture(f);
    await settle(f, slot);
    expect(slot.status).toContain("at least 2 blocks");
  });

  it("allows all matched prefabs when minMatchedBlockCount is 0", async () => {
    const f = build({ stone: { house_01: 5, trader_01: 1 } });
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "stone";
    f.minMatchedBlockCount = 0;
    const slot = capture(f);
    await settle(f, slot);
    const names = slot.prefabs.map((p) => p.name);
    expect(names).toContain("house_01");
    expect(names).toContain("trader_01");
  });

  it("treats negative minMatchedBlockCount as 0", async () => {
    const f = build({ stone: { house_01: 5, trader_01: 1 } });
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "stone";
    f.minMatchedBlockCount = -1;
    const slot = capture(f);
    await settle(f, slot);
    const names = slot.prefabs.map((p) => p.name);
    expect(names).toContain("house_01");
    expect(names).toContain("trader_01");
  });

  it("caps matchedBlocks while keeping the true count and type total", async () => {
    const typeCount = MATCHED_BLOCKS_LIMIT + 5;
    const blockCounts: BlockPrefabCounts = {};
    for (let i = 0; i < typeCount; i++) {
      const name = `block_${i.toString().padStart(2, "0")}`;
      blockCounts[name] = { house_01: i + 1 };
    }
    const f = build(blockCounts);
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "block_";
    const slot = capture(f);
    await settle(f, slot);

    const house = slot.prefabs.find((p) => p.name === "house_01");
    expect(house).toBeDefined();
    const blocks = house?.matchedBlocks ?? [];
    expect(blocks.length).toBe(MATCHED_BLOCKS_LIMIT);
    expect(house?.matchedBlockTypeCount).toBe(typeCount);
    // INVARIANT: matchedBlockCount sums every matched type, not just the transmitted ones capped by MATCHED_BLOCKS_LIMIT.
    const fullSum = Array.from({ length: typeCount }, (_, i) => i + 1).reduce(
      (a, b) => a + b,
      0,
    );
    expect(house?.matchedBlockCount).toBe(fullSum);
    const counts = blocks.map((b) => b.count ?? 0);
    expect(counts).toEqual(counts.toSorted((a, b) => b - a));
    expect(counts[0]).toBe(typeCount);
  });

  it("breaks matchedBlocks count ties by name ascending", async () => {
    const typeCount = MATCHED_BLOCKS_LIMIT + 5;
    const blockCounts: BlockPrefabCounts = {};
    for (let i = 0; i < typeCount; i++) {
      const name = `block_${i.toString().padStart(2, "0")}`;
      blockCounts[name] = { house_01: 7 };
    }
    const f = build(blockCounts);
    f.all = prefabs;
    f.preExcludes = [];
    f.blockFilterRegexp = "block_";
    const slot = capture(f);
    await settle(f, slot);

    const house = slot.prefabs.find((p) => p.name === "house_01");
    const names = (house?.matchedBlocks ?? []).map((b) => b.name);
    const expected = Array.from(
      { length: MATCHED_BLOCKS_LIMIT },
      (_, i) => `block_${i.toString().padStart(2, "0")}`,
    );
    expect(names).toEqual(expected);
  });

  it("stops streaming chunks when input changes mid-stream", async () => {
    // WHY: CHUNK_SIZE * 3 with no filters guarantees the result exceeds CHUNK_SIZE, leaving a remainder for the abort path to actually skip.
    const many: Prefab[] = Array.from({ length: CHUNK_SIZE * 3 }, (_, i) => ({
      name: `prefab_${i.toString().padStart(3, "0")}`,
      x: 0,
      y: 0,
      z: 0,
      yIsGroundLevel: false,
    }));
    const f = build();
    f.all = many;
    f.preExcludes = [];
    const slot = capture(f);

    // WHY: the header and the first chunk arrive synchronously because the stream is detached.
    await f.updateImmediately();
    expect(slot.total).toBe(many.length);
    expect(slot.prefabs.length).toBe(CHUNK_SIZE);

    // WHY: bumpInputVersion() is what the UI calls on each keystroke.
    f.bumpInputVersion();

    // INVARIANT: reducing to a single macrotask yield can miss the pre-post staleness check.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(slot.prefabs.length).toBe(CHUNK_SIZE);
  });

  it("does not dispatch a header for a superseded run", async () => {
    const f = build();
    f.all = prefabs;
    f.preExcludes = [];
    const slot = capture(f);

    // WHY: bumping the input version before the run's awaits resolve trips the pre-header staleness check, so no header should be dispatched.
    const pending = f.updateImmediately();
    f.bumpInputVersion();
    await pending;

    expect(slot.headers).toBe(0);
    expect(slot.prefabs.length).toBe(0);
  });

  describe("distance and direction from the flag", () => {
    const flag: GameCoords = { type: "game", x: 1000, z: -2000 };

    function prefabFromFlag(
      name: string,
      dx: number,
      dz: number,
      rotation?: Prefab["rotation"],
    ): Prefab {
      return {
        name,
        x: flag.x + dx,
        y: 0,
        z: flag.z + dz,
        rotation,
        yIsGroundLevel: false,
      };
    }

    async function filterWithFlag(
      all: Prefab[],
      meshSizes: PrefabMeshSizes = {},
      tiers: PrefabDifficulties = {},
    ): Promise<HighlightedPrefab[]> {
      const f = build({}, meshSizes, tiers);
      f.all = all;
      f.markCoords = flag;
      const slot = capture(f);
      await settle(f, slot);
      return slot.prefabs;
    }

    it.each([
      { dx: 30, dz: 40, distance: 50 },
      { dx: -300, dz: -400, distance: 500 },
      { dx: 1, dz: 1, distance: 1 },
      { dx: 2, dz: 2, distance: 3 },
    ])(
      "rounds the straight-line distance for an offset of ($dx, $dz)",
      async ({ dx, dz, distance }) => {
        const [p] = await filterWithFlag([prefabFromFlag("house_01", dx, dz)]);
        expect(p.distance?.[1]).toBe(distance);
      },
    );

    // WHY: a 20x60 prefab with its corner at (20, 10) from the flag has its centre at (30, 40), or at (50, 20) when an odd rotation swaps width and depth.
    it.each([
      { rotation: undefined, distance: ["NE", 50] },
      { rotation: 0, distance: ["NE", 50] },
      { rotation: 1, distance: ["E", 54] },
      { rotation: 2, distance: ["NE", 50] },
      { rotation: 3, distance: ["E", 54] },
    ] as const)(
      "measures to the prefab centre with rotation $rotation",
      async ({ rotation, distance }) => {
        const [p] = await filterWithFlag(
          [prefabFromFlag("house_01", 20, 10, rotation)],
          { house_01: [20, 60, 10, 0] },
        );
        expect(p.distance).toEqual(distance);
      },
    );

    it.each([
      { dx: 0, dz: 10, direction: "N" },
      { dx: 10, dz: 10, direction: "NE" },
      { dx: 10, dz: 0, direction: "E" },
      { dx: 10, dz: -10, direction: "SE" },
      { dx: 0, dz: -10, direction: "S" },
      { dx: -10, dz: -10, direction: "SW" },
      { dx: -10, dz: 0, direction: "W" },
      { dx: -10, dz: 10, direction: "NW" },
    ])(
      "points $direction for an offset of ($dx, $dz)",
      async ({ dx, dz, direction }) => {
        const [p] = await filterWithFlag([prefabFromFlag("house_01", dx, dz)]);
        expect(p.distance?.[0]).toBe(direction);
      },
    );

    // WHY: tan 22.5° = √2 − 1 ≈ 0.414214 lies between 70/169 and 29/70, so each pair of offsets straddles one sector boundary.
    it.each([
      { dx: 169, dz: 70, direction: "E" },
      { dx: 70, dz: 29, direction: "NE" },
      { dx: 29, dz: 70, direction: "NE" },
      { dx: 70, dz: 169, direction: "N" },
      { dx: -70, dz: 169, direction: "N" },
      { dx: -29, dz: 70, direction: "NW" },
      { dx: -70, dz: 29, direction: "NW" },
      { dx: -169, dz: 70, direction: "W" },
      { dx: -169, dz: -70, direction: "W" },
      { dx: -70, dz: -29, direction: "SW" },
      { dx: -29, dz: -70, direction: "SW" },
      { dx: -70, dz: -169, direction: "S" },
      { dx: 70, dz: -169, direction: "S" },
      { dx: 29, dz: -70, direction: "SE" },
      { dx: 70, dz: -29, direction: "SE" },
      { dx: 169, dz: -70, direction: "E" },
    ])(
      "points $direction next to a sector boundary at ($dx, $dz)",
      async ({ dx, dz, direction }) => {
        const [p] = await filterWithFlag([prefabFromFlag("house_01", dx, dz)]);
        expect(p.distance?.[0]).toBe(direction);
      },
    );

    it("has no direction when the flag is on the prefab centre", async () => {
      const [p] = await filterWithFlag([prefabFromFlag("house_01", -10, -30)], {
        house_01: [20, 60, 10, 0],
      });
      expect(p.distance).toEqual([null, 0]);
    });

    it("sorts by distance, then by difficulty, then by name", async () => {
      const result = await filterWithFlag(
        [
          prefabFromFlag("a_far", 300, 0),
          prefabFromFlag("c_tie", -50, 0),
          prefabFromFlag("d_tie_hard", 0, 50),
          prefabFromFlag("b_tie", 30, 40),
          prefabFromFlag("z_near", 0, -10),
        ],
        {},
        { a_far: 5, d_tie_hard: 3 },
      );
      expect(result.map((p) => p.name)).toEqual([
        "z_near",
        "d_tie_hard",
        "b_tie",
        "c_tie",
        "a_far",
      ]);
    });
  });
});
