import { describe, expect, test } from "vitest";
import { buildTileIndex, footprintColorHex } from "../lib/footprint-color.ts";
import {
  footprintOutlineRect,
  footprintOutlineWidth,
} from "../worker/lib/footprint-outline.ts";

describe("footprintOutlineWidth", () => {
  test.each([0.04, 0.12, 0.24])(
    "is one canvas pixel on a zoomed-out map (scale %d)",
    (scale) => {
      expect(footprintOutlineWidth(scale) * scale).toBeCloseTo(1);
    },
  );

  test.each([0.6, 1])(
    "stays two blocks wide on a zoomed-in map (scale %d)",
    (scale) => {
      expect(footprintOutlineWidth(scale)).toBe(2);
    },
  );
});

describe("footprintOutlineRect", () => {
  const footprint = { x: 100, y: 200, width: 25, height: 40 };

  test("keeps the whole line outside a white footprint", () => {
    const lineWidth = 8;
    const rect = footprintOutlineRect("#ffffff", footprint, lineWidth);
    expect(rect).toEqual({ x: 96, y: 196, width: 33, height: 48 });
  });

  test("outlines a wilderness prefab in its actual footprint colour", () => {
    const prefab = { name: "cabin_01", x: 0, y: 0, z: 0, yIsGroundLevel: true };
    const color = footprintColorHex(
      prefab,
      buildTileIndex([prefab]),
      { cabin_01: 1 },
      {},
    );
    expect(footprintOutlineRect(color, footprint, 8)).not.toBeNull();
  });

  test.each(["#00ffff", "#bfbfbf", "#994d4d"])(
    "leaves %s footprints without an outline",
    (color) => {
      expect(footprintOutlineRect(color, footprint, 8)).toBeNull();
    },
  );
});
