import {
  extractDensityScores,
  extractDifficulties,
  extractMeshSizes,
} from "../generate-prefab-properties-jsons.ts";
import { describe, expect, it } from "vitest";

function prefab(props: Record<string, string>) {
  return Object.entries(props).map(([name, value]) => ({ name, value }));
}

describe("extractDifficulties", () => {
  it("lists the prefabs with a difficulty above 0", () => {
    expect(
      extractDifficulties({
        tower: prefab({ DifficultyTier: "5" }),
        house: prefab({ DifficultyTier: "2" }),
        lot: prefab({ DifficultyTier: "0" }),
        sign: prefab({}),
      }),
    ).toEqual({ house: 2, tower: 5 });
  });

  it("throws on a malformed DifficultyTier", () => {
    expect(() =>
      extractDifficulties({ broken: prefab({ DifficultyTier: "3x" }) }),
    ).toThrow('Invalid integer "3x" in DifficultyTier of prefab broken');
  });
});

describe("extractDensityScores", () => {
  function withVertices(TotalVertices: string) {
    return [{ className: "Stats", properties: prefab({ TotalVertices }) }];
  }

  it("rounds TotalVertices to the nearest 100000", () => {
    expect(
      extractDensityScores({
        low: withVertices("49999"),
        high: withVertices("250000"),
        none: prefab({}),
      }),
    ).toEqual({ high: 3, low: 0, none: 0 });
  });

  it.each(["", "x", "280910x"])("throws on the TotalVertices %j", (raw) => {
    expect(() => extractDensityScores({ broken: withVertices(raw) })).toThrow(
      `Invalid integer "${raw}" in TotalVertices of prefab broken`,
    );
  });
});

describe("extractMeshSizes", () => {
  it("emits [x, z, y, yOffset] from PrefabSize and YOffset", () => {
    expect(
      extractMeshSizes({
        waterworks: prefab({ PrefabSize: "25, 22, 25", YOffset: "-13" }),
      }),
    ).toEqual({ waterworks: [25, 25, 22, -13] });
  });

  it("defaults yOffset to 0 when the property is absent", () => {
    expect(
      extractMeshSizes({ house: prefab({ PrefabSize: "10, 8, 12" }) }),
    ).toEqual({ house: [10, 12, 8, 0] });
  });

  it.each(["-1.5", ""])("throws on the YOffset %j", (YOffset) => {
    expect(() =>
      extractMeshSizes({
        broken: prefab({ PrefabSize: "10, 8, 12", YOffset }),
      }),
    ).toThrow(`Invalid integer "${YOffset}" in YOffset of prefab broken`);
  });

  it("skips prefabs without a PrefabSize", () => {
    expect(extractMeshSizes({ p: prefab({ DifficultyTier: "3" }) })).toEqual(
      {},
    );
  });

  it("throws on a PrefabSize that is not three integers", () => {
    for (const PrefabSize of [
      "10, 8",
      "10, 8, 12, 4",
      "10, x, 20",
      "10, 8, 1.5",
      "10, 8, a1",
    ]) {
      expect(() => extractMeshSizes({ p: prefab({ PrefabSize }) })).toThrow(
        /PrefabSize/,
      );
    }
  });

  it("skips prefabs with a non-positive footprint", () => {
    expect(extractMeshSizes({ p: prefab({ PrefabSize: "0, 8, 12" }) })).toEqual(
      {},
    );
    expect(extractMeshSizes({ p: prefab({ PrefabSize: "10, 8, 0" }) })).toEqual(
      {},
    );
  });

  it("sorts entries by prefab name", () => {
    const out = extractMeshSizes({
      zebra: prefab({ PrefabSize: "1, 1, 1" }),
      apple: prefab({ PrefabSize: "2, 2, 2" }),
    });
    expect(Object.keys(out)).toEqual(["apple", "zebra"]);
  });
});
