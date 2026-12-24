import * as three from "three";
import { describe, expect, it } from "vitest";
import { terrainHitPoint } from "../index/terrain-viewer/terrain-hit.ts";

function terrain(elevationAt: (x: number, z: number) => number) {
  const geo = new three.PlaneGeometry(200, 100, 40, 25);
  geo.rotateX(-Math.PI / 2);
  const position = geo.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    position.setY(i, elevationAt(position.getX(i), position.getZ(i)));
  }
  return geo;
}

function rayTo(from: [number, number, number], to: [number, number, number]) {
  const origin = new three.Vector3(...from);
  const direction = new three.Vector3(...to).sub(origin).normalize();
  return new three.Ray(origin, direction);
}

function expectPoint(
  actual: three.Vector3 | null,
  expected: [number, number, number],
) {
  expect(actual).not.toBeNull();
  for (const [i, value] of expected.entries()) {
    expect(actual?.getComponent(i)).toBeCloseTo(value, 6);
  }
}

const hills = terrain(
  (x, z) => 15 + 10 * Math.sin(x / 7) * Math.cos(z / 5) + 5 * Math.sin(x * z),
);

describe("terrainHitPoint", () => {
  it("matches the mesh raycast from every side", () => {
    const mesh = new three.Mesh(hills, new three.MeshBasicMaterial());
    const raycaster = new three.Raycaster();
    let hits = 0;
    let misses = 0;
    for (let i = 0; i < 6; i++) {
      // WHY: the offsets keep rays off grid lines, where the mesh raycast itself can slip through.
      const angle = (i / 6) * 2 * Math.PI + 0.01;
      const from: [number, number, number] = [
        150 * Math.cos(angle),
        35 + (i % 4) * 30,
        150 * Math.sin(angle),
      ];
      for (let x = -130; x <= 130; x += 20) {
        for (let z = -70; z <= 70; z += 10) {
          const ray = rayTo(from, [x + 0.1, 0, z + 0.2]);
          raycaster.ray.copy(ray);
          const expected = raycaster.intersectObject(mesh)[0];
          const actual = terrainHitPoint(hills, ray);
          if (expected) {
            hits++;
            expectPoint(actual, expected.point.toArray());
          } else {
            misses++;
            expect(actual).toBeNull();
          }
        }
      }
    }
    expect(hits).toBeGreaterThan(200);
    expect(misses).toBeGreaterThan(50);
  });

  it("hits straight below and along a grid axis", () => {
    const flat = terrain(() => 12);
    for (const from of [
      [3, 90, 4],
      [-190, 90, 4],
      [3, 90, 190],
    ] as const) {
      const ray = rayTo([...from], [3, 12, 4]);
      expectPoint(terrainHitPoint(flat, ray), [3, 12, 4]);
    }
  });

  it("does not slip through along a grid line", () => {
    for (let z = -49; z <= 45; z++) {
      for (const drift of [0, 1e-16, -1e-16]) {
        const ray = rayTo([0, 90, 150], [0, 15, z]);
        ray.direction.x = drift;
        expectPoint(terrainHitPoint(hills, ray), [0, 15, z]);
      }
    }
  });

  it("misses beside, away from and above the terrain", () => {
    expect(terrainHitPoint(hills, rayTo([101, 90, 0], [101, 0, 0]))).toBe(null);
    expect(terrainHitPoint(hills, rayTo([150, 90, 0], [300, 0, 0]))).toBeNull();
    expect(terrainHitPoint(hills, rayTo([-150, 90, 0], [0, 95, 0]))).toBeNull();
  });
});
