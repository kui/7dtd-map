import * as three from "three";
import { describe, expect, it } from "vitest";
import { threePlaneSize } from "../lib/utils.ts";
import {
  CANVAS_CENTRE,
  ground,
  MIDDLE,
  setup,
  TERRAIN,
  type Viewer,
} from "./camera-viewer.ts";

/** Angle between the view direction and the ground: 90 looks straight down. */
function pitchDeg({ camera }: Viewer): number {
  const { x, y, z } = camera.getWorldDirection(camera.position.clone());
  return (Math.atan2(-y, Math.hypot(x, z)) * 180) / Math.PI;
}

function viewCentre(v: Viewer): three.Vector3 {
  return ground(v, CANVAS_CENTRE);
}

function viewDistance(v: Viewer): number {
  return v.camera.position.distanceTo(viewCentre(v));
}

function expectPoint(actual: three.Vector3, [x, y, z]: number[]) {
  expect(actual.x).toBeCloseTo(x, 6);
  expect(actual.y).toBeCloseTo(y, 6);
  expect(actual.z).toBeCloseTo(z, 6);
}

function middleDrag(v: Viewer, dx: number, dy: number) {
  const [x, y] = CANVAS_CENTRE;
  v.move(CANVAS_CENTRE, 0);
  v.move([x + dx, y + dy], MIDDLE);
}

it("starts 45° above the map centre, one map height away", () => {
  const v = setup();
  expectPoint(v.camera.position, [0, 2048, 2048]);
  expectPoint(viewCentre(v), [0, 0, 0]);
  expect(pitchDeg(v)).toBeCloseTo(45);
});

describe("projection", () => {
  it("draws from 1 unit away to 2 map heights away", () => {
    const { camera } = setup();
    camera.updateMatrixWorld();
    const distanceAtDepth = (ndcZ: number) =>
      new three.Vector3(0, 0, ndcZ)
        .unproject(camera)
        .distanceTo(camera.position);
    expect(distanceAtDepth(-1)).toBeCloseTo(1);
    expect(distanceAtDepth(1)).toBeCloseTo(4096);
  });

  it("follows the aspect ratio of the resized canvas", () => {
    const { camera, controller } = setup();
    controller.onResizeCanvas(2);
    const corner = new three.Vector3(1, 1, 0).applyMatrix4(
      camera.projectionMatrixInverse,
    );
    expect(corner.x / corner.y).toBeCloseTo(2);
  });
});

describe("tilt", () => {
  const inputs: [string, (v: Viewer) => void, number][] = [
    ["R for 0.2s", (v) => v.hold("KeyR", 1, 200), 36],
    ["F for 0.2s", (v) => v.hold("KeyF", 1, 200), 54],
    ["a 100px middle drag up", (v) => middleDrag(v, 0, -100), 36],
    ["a 100px middle drag down", (v) => middleDrag(v, 0, 100), 54],
    ["a sideways middle drag", (v) => middleDrag(v, 100, 0), 45],
    [
      "R for 0.1s with a 100px middle drag down",
      (v) => {
        middleDrag(v, 0, 100);
        v.hold("KeyR", 1, 100);
      },
      49.5,
    ],
  ];
  for (const [label, input, expected] of inputs) {
    it(`goes from 45° to ${expected}° around the view centre on ${label}`, () => {
      const v = setup();
      v.hold("KeyD", 1, 1000);
      v.hold("KeyW", 1, 1000);
      const centre = viewCentre(v);
      const distance = viewDistance(v);
      input(v);
      v.controller.update(16);
      expect(pitchDeg(v)).toBeCloseTo(expected);
      expectPoint(viewCentre(v), centre.toArray());
      expect(viewDistance(v)).toBeCloseTo(distance);
    });
  }

  it("adds up the middle drag within a frame and applies it once", () => {
    const v = setup();
    middleDrag(v, 0, 40);
    middleDrag(v, 0, 60);
    v.controller.update(16);
    expect(pitchDeg(v)).toBeCloseTo(54);
    v.controller.update(16);
    expect(pitchDeg(v)).toBeCloseTo(54);
  });

  it("stops at 30° above the ground and tilts back at once", () => {
    const v = setup();
    v.hold("KeyR", 1000, 1);
    expect(pitchDeg(v)).toBeCloseTo(30);
    v.hold("KeyF", 100, 1);
    expect(pitchDeg(v)).toBeGreaterThan(34);
  });

  it("stops at straight down and tilts back at once", () => {
    const v = setup();
    // WHY: from the initial distance the height limit is reached first.
    v.hold("Equal", 1, 2000);
    const distance = viewDistance(v);
    v.hold("KeyF", 1500, 1);
    expect(pitchDeg(v)).toBeCloseTo(90);
    expect(viewDistance(v)).toBeCloseTo(distance);
    expectPoint(viewCentre(v), [0, 0, 0]);
    v.hold("KeyR", 100, 1);
    expect(pitchDeg(v)).toBeLessThan(86);
  });

  it("keeps looking at the same point while F is held at straight down", () => {
    const v = setup();
    // WHY: only close to the ground and far from the origin does the horizontal distance round to 0.
    v.hold("Equal", 1, 3500);
    v.hold("KeyW", 1, 72_000);
    const centre = viewCentre(v);
    v.hold("KeyF", 200, 16);
    expect(pitchDeg(v)).toBeCloseTo(90);
    expectPoint(viewCentre(v), centre.toArray());
  });

  const jumps: [string, number, number, string, number][] = [
    ["up", -900, 30, "KeyF", 34.5],
    ["up past the opposite side", -2500, 30, "KeyF", 34.5],
    ["down", 900, 90, "KeyR", 85.5],
    ["down past the opposite side", 2500, 90, "KeyR", 85.5],
  ];
  for (const [label, dy, limit, back, afterBack] of jumps) {
    it(`stops at ${limit}° when one frame drags far ${label}, and tilts back`, () => {
      const v = setup();
      // WHY: from the initial distance the height limit is reached first.
      v.hold("Equal", 1, 2000);
      const distance = viewDistance(v);
      middleDrag(v, 0, dy);
      v.controller.update(16);
      expect(pitchDeg(v)).toBeCloseTo(limit);
      expect(viewDistance(v)).toBeCloseTo(distance);
      expectPoint(viewCentre(v), [0, 0, 0]);
      v.hold(back, 1, 100);
      expect(pitchDeg(v)).toBeCloseTo(afterBack);
    });
  }

  it("slides along the height limit of 1.2 map heights", () => {
    const v = setup();
    v.hold("KeyF", 1, 500);
    expect(v.camera.position.y).toBeCloseTo(2457.6);
    expect(pitchDeg(v)).toBeGreaterThan(60);
    expectPoint(viewCentre(v), [0, 0, 0]);
  });

  it("slides along the height of the highest possible terrain", () => {
    const v = setup();
    v.hold("Equal", 1, 4450);
    expect(v.camera.position.y).toBeGreaterThan(85);
    v.hold("KeyR", 1, 300);
    // WHY: 255m on a map drawn at 3m per unit.
    expect(v.camera.position.y).toBeCloseTo(85);
    expect(pitchDeg(v)).toBeLessThan(40);
    expectPoint(viewCentre(v), [0, 0, 0]);
  });
});

describe("zoom", () => {
  // WHY: the terrain is 2048 wide, and 5000px of wheel cover its width.
  const inputs: [string, (v: Viewer) => void, number][] = [
    ["500px of wheel up", (v) => v.wheel(-500), 204.8],
    ["500px of wheel down", (v) => v.wheel(500), -204.8],
    [
      "5 lines of wheel up",
      (v) => v.wheel(-5, WheelEvent.DOM_DELTA_LINE),
      32.768,
    ],
    [
      "1 page of wheel up",
      (v) => v.wheel(-1, WheelEvent.DOM_DELTA_PAGE),
      327.68,
    ],
    ["+ for 0.5s", (v) => v.hold("Equal", 1, 500), 307.2],
    ["- for 0.5s", (v) => v.hold("Minus", 1, 500), -307.2],
    [
      "500px of wheel up with + for 0.5s",
      (v) => {
        v.wheel(-500);
        v.hold("Equal", 1, 500);
      },
      512,
    ],
  ];
  for (const [label, input, expected] of inputs) {
    it(`moves ${expected} towards the view centre on ${label}`, () => {
      const v = setup();
      const distance = viewDistance(v);
      input(v);
      v.controller.update(16);
      expect(distance - viewDistance(v)).toBeCloseTo(expected);
      expect(pitchDeg(v)).toBeCloseTo(45);
      expectPoint(viewCentre(v), [0, 0, 0]);
    });
  }

  it("follows the view direction after a tilt", () => {
    const v = setup();
    v.hold("KeyR", 1, 200);
    const distance = viewDistance(v);
    v.wheel(-500);
    v.controller.update(16);
    expect(distance - viewDistance(v)).toBeCloseTo(204.8);
    expectPoint(viewCentre(v), [0, 0, 0]);
  });

  it("adds up the wheel within a frame and applies it once", () => {
    const v = setup();
    const distance = viewDistance(v);
    v.wheel(-200);
    v.wheel(-300);
    v.controller.update(16);
    v.controller.update(16);
    expect(distance - viewDistance(v)).toBeCloseTo(204.8);
  });

  it("stops above the highest possible terrain and zooms out at once", () => {
    const v = setup();
    v.hold("Equal", 6000, 1);
    // WHY: 255m on a map drawn at 3m per unit.
    expect(v.camera.position.y).toBeGreaterThanOrEqual(85);
    expect(v.camera.position.y).toBeLessThan(85.5);
    v.hold("Minus", 100, 1);
    expect(v.camera.position.y).toBeGreaterThan(120);
  });

  it("stops below 1.2 map heights and zooms in at once", () => {
    const v = setup();
    v.hold("Minus", 6000, 1);
    expect(v.camera.position.y).toBeLessThanOrEqual(2457.6);
    expect(v.camera.position.y).toBeGreaterThan(2457.1);
    v.hold("Equal", 100, 1);
    expect(v.camera.position.y).toBeLessThan(2420);
  });
});

describe("key pan", () => {
  /** 120 km/h in metres per second. */
  const SPEED = 100 / 3;
  const keys: [string, number, number][] = [
    ["KeyD", 1, 0],
    ["KeyA", -1, 0],
    ["KeyW", 0, -1],
    ["KeyS", 0, 1],
  ];

  // WHY: the controller counts the terrain width plus 1 as the map width.
  function setupOneMetrePerUnit() {
    const v = setup();
    v.controller.onUpdateTerrain(2049, TERRAIN);
    return v;
  }

  for (const [code, x, z] of keys) {
    it(`moves along one axis at 120 km/h: ${code}`, () => {
      const v = setupOneMetrePerUnit();
      v.hold(code, 1, 3000);
      expectPoint(viewCentre(v), [x * 100, 0, z * 100]);
      expectPoint(v.camera.position, [x * 100, 2048, 2048 + z * 100]);
    });
  }

  it("covers the same distance on a map drawn at 3m per unit", () => {
    const v = setup();
    v.controller.onUpdateTerrain(3 * 2049, TERRAIN);
    v.hold("KeyD", 1, 3000);
    expectPoint(viewCentre(v), [100 / 3, 0, 0]);
  });

  it("moves along both axes with two keys", () => {
    const v = setupOneMetrePerUnit();
    v.key("keydown", "KeyD");
    v.key("keydown", "KeyW");
    v.controller.update(3000);
    expectPoint(viewCentre(v), [100, 0, -100]);
  });

  it("is 4 times faster only while Shift is down", () => {
    const v = setupOneMetrePerUnit();
    const step = () => {
      const before = v.camera.position.x;
      v.controller.update(1000);
      return v.camera.position.x - before;
    };
    v.key("keydown", "KeyD", { shiftKey: true });
    expect(step()).toBeCloseTo(4 * SPEED);
    v.key("keyup", "ShiftLeft", { shiftKey: false });
    expect(step()).toBeCloseTo(SPEED);
    v.key("keydown", "ShiftLeft", { shiftKey: true });
    expect(step()).toBeCloseTo(4 * SPEED);
    // WHY: releasing another key must keep the boost.
    v.key("keyup", "KeyW", { shiftKey: true });
    expect(step()).toBeCloseTo(4 * SPEED);
    v.key("keydown", "KeyD", { shiftKey: false });
    expect(step()).toBeCloseTo(SPEED);
  });

  // WHY: a wide map, so that mixing up the two axes fails.
  const WIDE = threePlaneSize(2048, 1024);
  const edges: [string, string, string, "x" | "z", number][] = [
    ["east", "KeyD", "KeyA", "x", 1024],
    ["west", "KeyA", "KeyD", "x", -1024],
    ["north", "KeyW", "KeyS", "z", -512],
    ["south", "KeyS", "KeyW", "z", 512],
  ];
  function setupAtEdge(code: string) {
    const v = setup();
    v.controller.onUpdateTerrain(2049, WIDE);
    v.hold(code, 4000, 10);
    return v;
  }

  for (const [label, code, back, axis, edge] of edges) {
    const other = axis === "x" ? "z" : "x";

    it(`stops the view centre at the ${label} edge and moves back at once`, () => {
      const v = setupAtEdge(code);
      const stopped = viewCentre(v);
      expect(Math.abs(stopped[axis])).toBeLessThanOrEqual(Math.abs(edge));
      expect(Math.abs(stopped[axis] - edge)).toBeLessThan(2);
      expect(stopped[other]).toBeCloseTo(0);
      v.hold(back, 30, 10);
      expect(Math.abs(viewCentre(v)[axis] - edge)).toBeGreaterThan(5);
    });

    it(`still moves along the ${label} edge`, () => {
      const v = setupAtEdge(code);
      const stopped = viewCentre(v);
      v.key("keydown", code);
      v.hold(axis === "x" ? "KeyW" : "KeyD", 30, 10);
      const moved = viewCentre(v);
      expect(moved[axis]).toBeCloseTo(stopped[axis]);
      expect(Math.abs(moved[other])).toBeGreaterThan(5);
    });

    it(`tilts around the stopped view centre at the ${label} edge`, () => {
      const v = setupAtEdge(code);
      const stopped = viewCentre(v);
      v.key("keydown", code);
      v.hold("KeyR", 1, 100);
      expect(pitchDeg(v)).toBeCloseTo(40.5);
      expectPoint(viewCentre(v), stopped.toArray());
    });
  }
});
