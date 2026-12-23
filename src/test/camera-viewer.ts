import * as three from "three";
import { vi } from "vitest";
import { TerrainViewerCameraController } from "../index/terrain-viewer/camera-controller.ts";
import { threePlaneSize } from "../lib/utils.ts";

export const TERRAIN = threePlaneSize(2048, 2048);
export const LEFT = 1;
export const MIDDLE = 4;
export const RIGHT = 2;
export const CANVAS_CENTRE: Point = [800, 450];

export type Point = [x: number, y: number];

class FakeCanvas extends EventTarget {
  rect = { left: 0, top: 0, width: 1600, height: 900 };
  getBoundingClientRect() {
    return this.rect;
  }
}

/** Stubs globals, so callers have to run `vi.unstubAllGlobals()` after each test. */
export function setup(
  options: ConstructorParameters<typeof TerrainViewerCameraController>[2] = {},
) {
  const windowEvents = new EventTarget();
  vi.stubGlobal(
    "addEventListener",
    windowEvents.addEventListener.bind(windowEvents),
  );
  vi.stubGlobal("WheelEvent", { DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 });
  const canvas = new FakeCanvas();
  vi.stubGlobal("document", { activeElement: canvas });
  const camera = new three.PerspectiveCamera();
  const controller = new TerrainViewerCameraController(
    // SAFETY: the controller only uses the members that FakeCanvas has.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    canvas as unknown as HTMLCanvasElement,
    camera,
    options,
  );
  controller.onResizeCanvas(1600 / 900);
  controller.onUpdateTerrain(6144, TERRAIN);

  const fire = (type: string, props: object, target: EventTarget = canvas) => {
    const event = Object.assign(new Event(type, { cancelable: true }), props);
    Object.defineProperty(event, "target", { value: target });
    if (target !== windowEvents) target.dispatchEvent(event);
    // WHY: there is no DOM tree here, so bubble to the window by hand.
    windowEvents.dispatchEvent(event);
    return event;
  };
  let last: Point = [0, 0];
  const at = ([x, y]: Point) => {
    const movementX = x - last[0];
    const movementY = y - last[1];
    last = [x, y];
    return { clientX: x, clientY: y, movementX, movementY };
  };
  const key = (type: "keydown" | "keyup", code: string, props: object = {}) =>
    fire(type, { code, ...props });

  return {
    canvas,
    camera,
    controller,
    down: (p: Point, target: EventTarget = canvas, button = 0) =>
      fire(
        "mousedown",
        { ...at(p), button, buttons: [LEFT, MIDDLE, RIGHT][button] },
        target,
      ),
    move: (p: Point, buttons = LEFT) =>
      fire("mousemove", { ...at(p), buttons }),
    up: () => fire("mouseup", { button: 0, buttons: 0 }, windowEvents),
    key,
    /** Holds a key for a number of frames, then releases it. */
    hold(code: string, frames: number, frameMsec: number) {
      key("keydown", code);
      for (let i = 0; i < frames; i++) controller.update(frameMsec);
      key("keyup", code);
    },
    wheel: (deltaY: number, deltaMode = 0) =>
      fire("wheel", { deltaY, deltaMode }),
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

export type Viewer = ReturnType<typeof setup>;

export function ground(v: Viewer, p: Point, elevation = 0): three.Vector3 {
  const point = v.groundAt(p, elevation);
  if (point === null) throw new Error(`No ground at ${p.join(",")}`);
  return point;
}
