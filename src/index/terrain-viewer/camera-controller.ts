import * as three from "three";
import type { ThreePlaneSize } from "../../types/7dtdmap.ts";
import { threePlaneSize } from "../../lib/utils.ts";
import { cursorToNdc } from "./cursor-ndc.ts";

const MOUSE_BUTTON_BITMASK = {
  left: 0b00000001,
  center: 0b00000100,
};

const UP = new three.Vector3(0, 1, 0);
const GROUND_PLANE = new three.Plane(UP, 0);
/** 90° in radians. */
const TILT_MAX_RAD = Math.PI / 2;
/** 30° in radians. */
const TILT_MIN_RAD = Math.PI / 6;
const MAX_ELEV = 255;

/** Horizontal pan speed of the movement keys, measured on the game map. */
const PAN_KMH = 120;

/** Speed multiplier applied to horizontal pan while Shift is held. */
const PAN_BOOST_MULTIPLIER = 4;

/**
 * Approximate pixel-equivalent multipliers for the non-pixel wheel
 * delta modes. Browsers report line and page units when a discrete
 * wheel is used, so converting to a pixel-like scale keeps zoom speed
 * consistent across input devices.
 */
const WHEEL_LINE_HEIGHT_PX = 16;
const WHEEL_PAGE_HEIGHT_PX = 800;

function normalizeWheelDelta(event: WheelEvent): number {
  switch (event.deltaMode) {
    case WheelEvent.DOM_DELTA_LINE:
      return event.deltaY * WHEEL_LINE_HEIGHT_PX;
    case WheelEvent.DOM_DELTA_PAGE:
      return event.deltaY * WHEEL_PAGE_HEIGHT_PX;
    default:
      return event.deltaY;
  }
}

/**
 * Keyboard action set. Movement actions translate to a signed axis
 * speed. `"toggle-help"` is one-shot. Extracted so the keymap can be
 * unit-tested independently of the controller and the DOM.
 */
export type CameraKeyAction =
  | "pan-left"
  | "pan-right"
  | "pan-up"
  | "pan-down"
  | "tilt-up"
  | "tilt-down"
  | "zoom-in"
  | "zoom-out"
  | "toggle-help"
  | null;

type MovementAction = Exclude<CameraKeyAction, null | "toggle-help">;

interface KeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

export function mapCameraKey(event: KeyEventLike): CameraKeyAction {
  // WHY: defer to the browser when a modifier is held so we do not steal shortcuts like Ctrl+R (reload) or Cmd+Left (history back).
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  switch (event.code) {
    case "KeyA":
    case "ArrowLeft":
      return "pan-left";
    case "KeyD":
    case "ArrowRight":
      return "pan-right";
    case "KeyW":
    case "ArrowUp":
      return "pan-up";
    case "KeyS":
    case "ArrowDown":
      return "pan-down";
    case "KeyR":
    case "PageUp":
      return "tilt-up";
    case "KeyF":
    case "PageDown":
      return "tilt-down";
    case "Equal":
    case "NumpadAdd":
      return "zoom-in";
    case "Minus":
    case "NumpadSubtract":
      return "zoom-out";
  }
  if (event.key === "?") return "toggle-help";
  return null;
}

interface CameraControllerOptions {
  onToggleHelp?: () => void;
  /** Elevation of the terrain hit by a world-space ray, or null on a miss. */
  terrainElevationAt?: (ray: three.Ray) => number | null;
}

export class TerrainViewerCameraController {
  camera: three.PerspectiveCamera;

  #canvas: HTMLCanvasElement;
  #terrainSize = threePlaneSize(1, 1);
  #mapWidth = 1;
  #minY = 1;
  #maxY = 1;

  /** Camera keys that are down, by `KeyboardEvent.code`. */
  #heldKeys = new Map<string, MovementAction>();
  /** Direction per axis: 1, -1, or 0. Derived from `#heldKeys`. */
  #speeds = { x: 0, y: 0, tilt: 0, zoom: 0 };
  #panBoost = 1;
  #mouseMove = {
    center: { x: 0, y: 0 },
    wheel: 0,
  };
  #drag = {
    /** Client coordinates up to which the drag is already in `pan`. */
    last: null as { x: number; y: number } | null,
    /** Horizontal plane at the grabbed elevation. */
    plane: new three.Plane(UP, 0),
    /** World-space camera translation awaiting the next `update()`. */
    pan: new three.Vector3(),
  };
  #raycaster = new three.Raycaster();
  #terrainElevationAt: (ray: three.Ray) => number | null;

  /** Reusable temporary vectors and ray to avoid per-frame heap allocation. */
  #cameraWork = {
    direction: new three.Vector3(),
    move: new three.Vector3(),
    groundPoint: new three.Vector3(),
    ray: new three.Ray(),
    tiltOffset: new three.Vector3(),
    cursorNdc: new three.Vector2(),
    dragFrom: new three.Vector3(),
    dragTo: new three.Vector3(),
  };

  #syncCameraWork(): void {
    this.camera.getWorldDirection(this.#cameraWork.direction);
    this.#cameraWork.ray.set(this.camera.position, this.#cameraWork.direction);
    const groundPoint = this.#cameraWork.ray.intersectPlane(
      GROUND_PLANE,
      this.#cameraWork.groundPoint,
    );
    if (groundPoint === null) {
      throw new Error("Camera ray is parallel to the XZ plane");
    }
  }

  constructor(
    canvas: HTMLCanvasElement,
    camera: three.PerspectiveCamera,
    options: CameraControllerOptions = {},
  ) {
    this.#canvas = canvas;
    this.camera = camera;
    this.#terrainElevationAt = options.terrainElevationAt ?? (() => null);

    canvas.addEventListener("keydown", (event) => {
      this.#panBoost = event.shiftKey ? PAN_BOOST_MULTIPLIER : 1;
      const action = mapCameraKey(event);
      if (action === null) return;
      if (action === "toggle-help") {
        event.preventDefault();
        options.onToggleHelp?.();
        return;
      }
      this.#heldKeys.set(event.code, action);
      this.#updateSpeeds();
      event.preventDefault();
    });
    canvas.addEventListener("keyup", (event) => {
      this.#panBoost = event.shiftKey ? PAN_BOOST_MULTIPLIER : 1;
      // WHY: not mapCameraKey, which ignores the release while a modifier is down.
      this.#heldKeys.delete(event.code);
      this.#updateSpeeds();
    });
    // WHY: a key released while the focus is elsewhere sends no keyup here.
    canvas.addEventListener("blur", () => {
      this.#heldKeys.clear();
      this.#updateSpeeds();
    });
    canvas.addEventListener("wheel", (event) => {
      if (canvas !== document.activeElement || event.deltaY === 0) return;
      event.preventDefault();
      this.#mouseMove.wheel += normalizeWheelDelta(event);
    });
    canvas.addEventListener("mousedown", (event) => {
      if (canvas !== document.activeElement) return;
      if (event.button === 0 || event.button === 1) {
        event.preventDefault();
      }
    });
    canvas.addEventListener("mousemove", (event) => {
      if (canvas !== document.activeElement) return;

      if ((event.buttons & MOUSE_BUTTON_BITMASK.left) > 0) {
        event.preventDefault();
        this.#dragTo(event.clientX, event.clientY);
      }

      if ((event.buttons & MOUSE_BUTTON_BITMASK.center) > 0) {
        event.preventDefault();
        this.#mouseMove.center.x += event.movementX;
        this.#mouseMove.center.y += event.movementY;
      }
    });
    // WHY: a drag can end without a mouseup reaching the page (e.g. Alt+Tab), so drop its position on any later press elsewhere or move without the button.
    globalThis.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      if (event.target === canvas) this.#grab(event.clientX, event.clientY);
      else this.#drag.last = null;
    });
    globalThis.addEventListener("mousemove", (event) => {
      if ((event.buttons & MOUSE_BUTTON_BITMASK.left) === 0) {
        this.#drag.last = null;
      }
    });
  }

  onResizeCanvas(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  onUpdateTerrain(mapWidth: number, terrainSize: ThreePlaneSize): void {
    this.#mapWidth = mapWidth;
    this.#terrainSize = terrainSize;
    this.#drag.last = null;
    this.#drag.pan.set(0, 0, 0);
    this.#minY = (MAX_ELEV * terrainSize.width) / mapWidth;
    this.#maxY = terrainSize.height * 1.2;

    // WHY: keep the far/near ratio bounded so the depth buffer retains precision at the terrain's far edge. The default near of 0.1 paired with a far proportional to terrain size produces a ratio around 40000, which causes Z-fighting on distant geometry.
    this.camera.near = 1;
    this.camera.far = this.#terrainSize.height * 2;
    this.camera.updateProjectionMatrix();
    this.camera.position.x = 0;
    this.camera.position.z = this.#terrainSize.height;
    this.camera.position.y = this.#terrainSize.height;
    this.camera.lookAt(0, 0, 0);
    this.#syncCameraWork();
  }

  update(deltaMsec: number): void {
    this.#moveCameraXZ(deltaMsec);
    this.#applyDragPan();
    this.#tiltCamera(deltaMsec);
    this.#moveCameraForward(deltaMsec);
  }

  #updateSpeeds(): void {
    const held = new Set(this.#heldKeys.values());
    const speed = (positive: MovementAction, negative: MovementAction) =>
      Number(held.has(positive)) - Number(held.has(negative));
    this.#speeds.x = speed("pan-right", "pan-left");
    this.#speeds.y = speed("pan-up", "pan-down");
    this.#speeds.tilt = speed("tilt-up", "tilt-down");
    this.#speeds.zoom = speed("zoom-in", "zoom-out");
  }

  /** Starts a drag at the terrain under the cursor, or at y=0 off the terrain. */
  #grab(x: number, y: number): void {
    this.#drag.last = { x, y };
    const ray = this.#cursorRay(x, y);
    this.#drag.plane.constant = -(this.#terrainElevationAt(ray) ?? 0);
  }

  /** Queues the pan that keeps the grabbed ground point under the cursor. */
  #dragTo(x: number, y: number): void {
    const { last, pan } = this.#drag;
    if (last === null) {
      this.#grab(x, y);
      return;
    }
    this.#drag.last = { x, y };
    const from = this.#projectCursor(last.x, last.y, this.#cameraWork.dragFrom);
    const to = this.#projectCursor(x, y, this.#cameraWork.dragTo);
    pan.add(from).sub(to);
  }

  #cursorRay(clientX: number, clientY: number): three.Ray {
    const ndc = cursorToNdc(
      this.#canvas,
      clientX,
      clientY,
      this.#cameraWork.cursorNdc,
    );
    this.#raycaster.setFromCamera(ndc, this.camera);
    return this.#raycaster.ray;
  }

  #projectCursor(
    clientX: number,
    clientY: number,
    target: three.Vector3,
  ): three.Vector3 {
    const ray = this.#cursorRay(clientX, clientY);
    // WHY: rays near or above the horizon hit the plane absurdly far away or never. Nothing is drawn past the far plane, so stopping there keeps the pan finite without affecting visible ground.
    const toFarPlane =
      this.camera.far / ray.direction.dot(this.#cameraWork.direction);
    const toPlane = ray.distanceToPlane(this.#drag.plane) ?? Infinity;
    return ray.at(Math.min(toPlane, toFarPlane), target);
  }

  #applyDragPan(): void {
    const { pan } = this.#drag;
    if (pan.x === 0 && pan.z === 0) return;

    const center = this.#cameraWork.groundPoint;
    const halfW = this.#terrainSize.width / 2;
    const halfH = this.#terrainSize.height / 2;
    this.camera.position.x +=
      three.MathUtils.clamp(center.x + pan.x, -halfW, halfW) - center.x;
    this.camera.position.z +=
      three.MathUtils.clamp(center.z + pan.z, -halfH, halfH) - center.z;
    pan.set(0, 0, 0);
    this.#syncCameraWork();
  }

  #moveCameraXZ(deltaMsec: number) {
    if (this.#speeds.x === 0 && this.#speeds.y === 0) return;

    const metresPerUnit = this.#mapWidth / (this.#terrainSize.width + 1);
    const metres =
      (PAN_KMH * 1000 * deltaMsec * this.#panBoost) / 1000 / 60 / 60;
    const deltaDistKey = metres / metresPerUnit;
    const deltaX = deltaDistKey * this.#speeds.x;
    const deltaZ = deltaDistKey * this.#speeds.y;

    if (deltaX !== 0) this.camera.position.x += deltaX;
    // WHY: Z is the negated counterpart of the pre-migration ground Y axis. The -90° X rotation that put the plane in Y-up maps old +Y to new -Z, so panning subtracts here where it used to add.
    if (deltaZ !== 0) this.camera.position.z -= deltaZ;

    this.#syncCameraWork();

    let needResync = false;
    const gx = this.#cameraWork.groundPoint.x;
    const halfW = this.#terrainSize.width / 2;
    if (gx < -halfW || halfW < gx) {
      this.camera.position.x -= deltaX;
      needResync = true;
    }
    const gz = this.#cameraWork.groundPoint.z;
    const halfH = this.#terrainSize.height / 2;
    if (gz < -halfH || halfH < gz) {
      this.camera.position.z += deltaZ;
      needResync = true;
    }
    if (needResync) this.#syncCameraWork();
  }

  #moveCameraForward(deltaMsec: number) {
    if (this.#mouseMove.wheel === 0 && this.#speeds.zoom === 0) return;
    const wheelDelta =
      (this.#mouseMove.wheel * this.#terrainSize.width) / -5000;
    this.#mouseMove.wheel = 0;
    // WHY: keyboard zoom advances roughly 30% of the terrain width per second at speed 1 to match the perceived feel of the mouse wheel at moderate use.
    const keyDelta =
      (this.#speeds.zoom * this.#terrainSize.width * 0.3 * deltaMsec) / 1000;
    const moveDelta = wheelDelta + keyDelta;
    const moveVector = this.#cameraWork.move
      .copy(this.#cameraWork.direction)
      .multiplyScalar(moveDelta);
    this.camera.position.add(moveVector);
    if (
      this.camera.position.y < this.#minY ||
      this.#maxY < this.camera.position.y
    ) {
      this.camera.position.sub(moveVector);
    }
    this.#syncCameraWork();
  }

  #tiltCamera(deltaMsec: number) {
    if (this.#mouseMove.center.y === 0 && this.#speeds.tilt === 0) return;

    // WHY: mouse tilt uses -(PI/2) rad per 1000 pixels of vertical movement (about 90° per drag height).
    const deltaRadMouse = this.#mouseMove.center.y * (-(Math.PI / 2) / 1000);

    // WHY: keypress tilt uses PI/4 rad per second (about 45°/s at speed 1).
    const deltaRadKey =
      (((this.#speeds.tilt * Math.PI) / 4) * deltaMsec) / 1000;

    const deltaRad = deltaRadMouse + deltaRadKey;
    this.#mouseMove.center.y = 0;

    const pivot = this.#cameraWork.groundPoint;
    const offset = this.#cameraWork.tiltOffset
      .copy(this.camera.position)
      .sub(pivot);
    const tiltRad = three.MathUtils.clamp(
      Math.atan2(offset.y, offset.z) - deltaRad,
      TILT_MIN_RAD,
      TILT_MAX_RAD,
    );
    const distance = offset.length();
    offset.set(
      0,
      three.MathUtils.clamp(
        distance * Math.sin(tiltRad),
        this.#minY - pivot.y,
        this.#maxY - pivot.y,
      ),
      distance * Math.cos(tiltRad),
    );

    this.camera.position.copy(pivot).add(offset);
    // WHY: not lookAt, which turns slightly off straight down at 90° and so makes the pivot drift.
    this.camera.rotation.set(-Math.atan2(offset.y, offset.z), 0, 0);
    this.#syncCameraWork();
  }
}
