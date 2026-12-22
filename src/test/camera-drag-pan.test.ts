import * as three from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerrainViewerCameraController } from "../index/terrain-viewer/camera-controller.ts";
import { threePlaneSize } from "../lib/utils.ts";

const TERRAIN = threePlaneSize(2048, 2048);
const LEFT = 1;
const MIDDLE = 4;

type Point = [x: number, y: number];

class FakeCanvas extends EventTarget {
  rect = { left: 0, top: 0, width: 1600, height: 900 };
  getBoundingClientRect() {
    return this.rect;
  }
}

function setup(terrainElevationAt?: (ray: three.Ray) => number | null) {
  const canvas = new FakeCanvas();
  vi.stubGlobal("document", { activeElement: canvas });
  const camera = new three.PerspectiveCamera();
  const controller = new TerrainViewerCameraController(
    canvas as unknown as HTMLCanvasElement,
    camera,
    { terrainElevationAt },
  );
  controller.onResizeCanvas(1600 / 900);
  controller.onUpdateTerrain(6144, TERRAIN);

  const dispatch = (
    on: EventTarget,
    target: EventTarget,
    type: string,
    props: object,
  ) => {
    const event = Object.assign(new Event(type), props);
    Object.defineProperty(event, "target", { value: target });
    on.dispatchEvent(event);
  };
  const fire = (type: string, props: object, target: EventTarget = canvas) => {
    if (target !== windowEvents) dispatch(target, target, type, props);
    // WHY: there is no DOM tree here, so bubble to the window by hand.
    dispatch(windowEvents, target, type, props);
  };
  let last: Point = [0, 0];
  const at = ([x, y]: Point) => {
    const movementX = x - last[0];
    const movementY = y - last[1];
    last = [x, y];
    return { clientX: x, clientY: y, movementX, movementY };
  };

  return {
    canvas,
    camera,
    controller,
    down: (p: Point, target: EventTarget = canvas) =>
      fire("mousedown", { ...at(p), button: 0, buttons: 1 }, target),
    move: (p: Point, buttons = LEFT) =>
      fire("mousemove", { ...at(p), buttons }),
    up: () => fire("mouseup", { button: 0, buttons: 0 }, windowEvents),
    key: (type: "keydown" | "keyup", code: string) => fire(type, { code }),
    wheel: (deltaY: number) => fire("wheel", { deltaY, deltaMode: 0 }),
    /** Ground point drawn at a client position, or null above the horizon. */
    groundAt([x, y]: Point, elevation = 0): three.Vector3 | null {
      const { left, top, width, height } = canvas.rect;
      camera.updateMatrixWorld();
      const raycaster = new three.Raycaster();
      raycaster.setFromCamera(
        new three.Vector2(
          ((x - left) / width) * 2 - 1,
          1 - ((y - top) / height) * 2,
        ),
        camera,
      );
      return raycaster.ray.intersectPlane(
        new three.Plane(new three.Vector3(0, 1, 0), -elevation),
        new three.Vector3(),
      );
    },
  };
}

type Viewer = ReturnType<typeof setup>;

let windowEvents: EventTarget;

beforeEach(() => {
  windowEvents = new EventTarget();
  vi.stubGlobal(
    "addEventListener",
    windowEvents.addEventListener.bind(windowEvents),
  );
  vi.stubGlobal("WheelEvent", { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function ground(v: Viewer, p: Point, elevation = 0): three.Vector3 {
  const point = v.groundAt(p, elevation);
  if (point === null) throw new Error(`No ground at ${p.join(",")}`);
  return point;
}

function expectSamePoint(actual: three.Vector3, expected: three.Vector3) {
  expect(actual.distanceTo(expected)).toBeLessThan(1e-6);
}

describe("drag pan", () => {
  const zooms: [string, number][] = [
    ["zoomed in", -4500],
    ["default zoom", 0],
    ["zoomed out", 600],
  ];
  for (const [label, wheel] of zooms) {
    it(`keeps the grabbed point under the cursor: ${label}`, () => {
      const v = setup();
      const y = v.camera.position.y;
      if (wheel !== 0) {
        v.wheel(wheel);
        v.controller.update(16);
        expect(v.camera.position.y).not.toBe(y);
      }
      const grabbed = ground(v, [800, 450]);
      v.down([800, 450]);
      for (const p of [
        [830, 470],
        [900, 400],
        [760, 520],
      ] as Point[]) {
        v.move(p);
        v.controller.update(16);
        expectSamePoint(ground(v, p), grabbed);
      }
    });
  }

  it("keeps the grabbed point under the cursor while tilted", () => {
    const v = setup();
    v.move([800, 450], 0);
    v.move([800, 600], MIDDLE);
    v.controller.update(16);
    const grabbed = ground(v, [600, 600]);
    v.down([600, 600]);
    v.move([700, 500]);
    v.controller.update(16);
    expectSamePoint(ground(v, [700, 500]), grabbed);
  });

  it("follows a straight vertical drag on the centre column", () => {
    const v = setup();
    const grabbed = ground(v, [800, 450]);
    v.down([800, 450]);
    v.move([800, 520]);
    v.controller.update(16);
    expectSamePoint(ground(v, [800, 520]), grabbed);
  });

  it("adds up several mousemoves within one frame", () => {
    const v = setup();
    const grabbed = ground(v, [800, 450]);
    v.down([800, 450]);
    v.move([850, 300]);
    v.move([700, 500]);
    v.move([820, 480]);
    v.controller.update(16);
    expectSamePoint(ground(v, [820, 480]), grabbed);
  });

  it("applies a move released before the next frame", () => {
    const v = setup();
    const grabbed = ground(v, [800, 450]);
    v.down([800, 450]);
    v.move([850, 480]);
    v.up();
    v.controller.update(16);
    expectSamePoint(ground(v, [850, 480]), grabbed);
  });

  const entries: [string, (v: Viewer) => void][] = [
    [
      "pressed on the HUD",
      (v) => {
        v.up();
        v.down([100, 100], new EventTarget());
      },
    ],
    [
      "pressed on the HUD after a missed mouseup",
      (v) => v.down([100, 100], new EventTarget()),
    ],
    [
      "pressed outside the window after a missed mouseup",
      (v) => v.move([700, 400], 0),
    ],
  ];
  for (const [label, press] of entries) {
    it(`starts from the entry point when ${label}`, () => {
      const v = setup();
      v.down([800, 450]);
      press(v);
      const before = v.camera.position.clone();
      v.move([300, 300]);
      v.controller.update(16);
      expectSamePoint(v.camera.position, before);
      const grabbed = ground(v, [300, 300]);
      v.move([320, 330]);
      v.controller.update(16);
      expectSamePoint(ground(v, [320, 330]), grabbed);
    });
  }

  it("forgets the previous drag when the terrain is reset", () => {
    const v = setup();
    const initial = v.camera.position.clone();
    v.down([800, 450]);
    v.move([850, 500]);
    v.controller.onUpdateTerrain(6144, TERRAIN);
    v.controller.update(16);
    expectSamePoint(v.camera.position, initial);
    v.move([300, 300]);
    v.controller.update(16);
    expectSamePoint(v.camera.position, initial);
  });

  it("drags from the press that focuses the canvas", () => {
    const v = setup();
    const grabbed = ground(v, [800, 450]);
    vi.stubGlobal("document", { activeElement: null });
    v.down([800, 450]);
    vi.stubGlobal("document", { activeElement: v.canvas });
    v.move([830, 480]);
    v.controller.update(16);
    expectSamePoint(ground(v, [830, 480]), grabbed);
  });

  it("stays glued when the canvas is resized mid-drag", () => {
    const v = setup();
    v.down([800, 450]);
    v.move([820, 470]);
    v.controller.update(16);
    v.canvas.rect = { left: 10, top: 20, width: 1000, height: 800 };
    v.controller.onResizeCanvas(1000 / 800);
    const underCursor = ground(v, [820, 470]);
    v.move([780, 500]);
    v.controller.update(16);
    expectSamePoint(ground(v, [780, 500]), underCursor);
  });

  it("stops the view centre on the map edge and moves back at once", () => {
    const v = setup();
    const centre: Point = [800, 450];
    v.down(centre);
    v.move([-800, 500]);
    v.controller.update(16);
    const stopped = ground(v, centre);
    expect(stopped.x).toBeCloseTo(TERRAIN.width / 2);
    // WHY: the axis that is not clamped must still follow the drag.
    expect(stopped.z).toBeLessThan(-100);

    const underCursor = ground(v, [-800, 500]);
    v.move([-790, 500]);
    v.controller.update(16);
    expectSamePoint(ground(v, [-790, 500]), underCursor);
  });

  const verticalEdges: [string, number, number][] = [
    ["north", 2000, -TERRAIN.height / 2],
    ["south", 0, TERRAIN.height / 2],
  ];
  for (const [label, y, edge] of verticalEdges) {
    it(`stops the view centre on the ${label} map edge`, () => {
      const v = setup();
      v.down([800, 450]);
      v.move([800, y]);
      v.controller.update(16);
      const centre = ground(v, [800, 450]);
      expect(centre.z).toBeCloseTo(edge);
      expect(centre.x).toBeCloseTo(0);
    });
  }

  it("keeps the pan finite and small above the horizon", () => {
    const v = setup();
    const above: Point = [800, -2000];
    expect(v.groundAt(above)).toBeNull();
    v.down(above);
    v.move([810, -2000]);
    v.controller.update(16);
    const { x, z } = v.camera.position;
    expect(x).toBeLessThan(0);
    expect(x).toBeGreaterThan(-100);
    expect(z).toBeCloseTo(TERRAIN.height);
  });

  it("does not jump when the cursor crosses the far-plane limit", () => {
    const v = setup();
    v.down([800, 200]);
    let previous = v.camera.position.z;
    for (let y = 199; y >= 0; y--) {
      v.move([800, y]);
      v.controller.update(16);
      const step = v.camera.position.z - previous;
      expect(step).toBeGreaterThanOrEqual(0);
      expect(step).toBeLessThan(15);
      previous = v.camera.position.z;
    }
  });

  it("combines with key pan, tilt and zoom in the same frame", () => {
    const others = (v: Viewer) => {
      v.key("keydown", "KeyD");
      v.key("keydown", "KeyR");
      v.key("keydown", "Equal");
      v.controller.update(16);
    };
    const without = setup();
    others(without);

    const v = setup();
    const pan = ground(v, [800, 450]).sub(ground(v, [830, 480]));
    v.down([800, 450]);
    v.move([830, 480]);
    others(v);
    expectSamePoint(
      v.camera.position,
      without.camera.position.clone().add(pan),
    );
    expect(v.camera.quaternion.angleTo(without.camera.quaternion)).toBeCloseTo(
      0,
    );
  });
});

describe("drag pan on elevated terrain", () => {
  const ELEVATION = 60;

  it("keeps the grabbed elevated point under the cursor", () => {
    const v = setup(() => ELEVATION);
    v.wheel(-4500);
    v.controller.update(16);
    const grabbed = ground(v, [800, 450], ELEVATION);
    v.down([800, 450]);
    for (const p of [
      [830, 470],
      [900, 300],
      [700, 600],
    ] as Point[]) {
      v.move(p);
      v.controller.update(16);
      expectSamePoint(ground(v, p, ELEVATION), grabbed);
    }
  });

  it("looks up the pressed point once and keeps its elevation", () => {
    const rays: three.Ray[] = [];
    const v = setup((ray) => {
      rays.push(ray.clone());
      return rays.length * ELEVATION;
    });
    const pressed = ground(v, [600, 300]);
    const grabbed = ground(v, [600, 300], ELEVATION);
    v.down([600, 300]);
    v.move([650, 350]);
    v.controller.update(16);
    v.move([700, 400]);
    v.controller.update(16);
    expect(rays).toHaveLength(1);
    expect(rays[0].distanceToPoint(pressed)).toBeLessThan(1e-6);
    expectSamePoint(ground(v, [700, 400], ELEVATION), grabbed);
  });

  it("falls back to y=0 when a later press misses the terrain", () => {
    const elevations = [ELEVATION, null];
    const v = setup(() => elevations.shift() ?? null);
    v.down([800, 450]);
    v.up();
    const grabbed = ground(v, [600, 300]);
    v.down([600, 300]);
    v.move([700, 400]);
    v.controller.update(16);
    expect(elevations).toHaveLength(0);
    expectSamePoint(ground(v, [700, 400]), grabbed);
  });

  it("grabs the elevation at the entry point of an outside drag", () => {
    const v = setup(() => ELEVATION);
    v.down([100, 100], new EventTarget());
    v.move([300, 300]);
    const grabbed = ground(v, [300, 300], ELEVATION);
    v.move([400, 420]);
    v.controller.update(16);
    expectSamePoint(ground(v, [400, 420], ELEVATION), grabbed);
  });
});

describe("key pan", () => {
  const keys: [string, number, number][] = [
    ["KeyD", 1, 0],
    ["KeyA", -1, 0],
    ["KeyW", 0, -1],
    ["KeyS", 0, 1],
  ];
  for (const [code, x, z] of keys) {
    it(`moves the camera along one axis: ${code}`, () => {
      const v = setup();
      const before = v.camera.position.clone();
      v.key("keydown", code);
      v.controller.update(16);
      const moved = v.camera.position.clone().sub(before);
      expect(moved.length()).toBeGreaterThan(0);
      expectSamePoint(moved.clone().normalize(), new three.Vector3(x, 0, z));
    });
  }
});
