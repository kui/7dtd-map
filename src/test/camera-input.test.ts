import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CANVAS_CENTRE,
  LEFT,
  MIDDLE,
  setup,
  type Viewer,
} from "./camera-viewer.ts";

const ELSEWHERE: [number, number] = [900, 550];

afterEach(() => {
  vi.unstubAllGlobals();
});

function pose({ camera }: Viewer): number[] {
  return [...camera.position.toArray(), ...camera.quaternion.toArray()];
}

describe("held keys", () => {
  for (const code of [
    "KeyA",
    "KeyD",
    "KeyW",
    "KeyS",
    "KeyR",
    "KeyF",
    "Equal",
    "Minus",
  ]) {
    it(`moves the camera until ${code} is released`, () => {
      const v = setup();
      const poses = [pose(v)];
      v.key("keydown", code);
      for (let i = 0; i < 2; i++) {
        v.controller.update(16);
        expect(poses).not.toContainEqual(pose(v));
        poses.push(pose(v));
      }
      v.key("keyup", code);
      v.controller.update(16);
      expect(pose(v)).toEqual(poses.at(-1));
    });
  }

  it("keeps moving when an unrelated key is released", () => {
    const v = setup();
    v.key("keydown", "KeyD");
    v.key("keyup", "KeyZ");
    v.key("keyup", "Slash", { key: "?" });
    const before = pose(v);
    v.controller.update(16);
    expect(pose(v)).not.toEqual(before);
  });
});

describe("help key", () => {
  it("toggles the help once per press and leaves the camera alone", () => {
    const onToggleHelp = vi.fn();
    const v = setup({ onToggleHelp });
    const before = pose(v);
    v.key("keydown", "Slash", { key: "?" });
    v.key("keyup", "Slash", { key: "?" });
    v.controller.update(16);
    expect(onToggleHelp).toHaveBeenCalledTimes(1);
    expect(pose(v)).toEqual(before);
  });

  it("is not triggered by a movement key", () => {
    const onToggleHelp = vi.fn();
    const v = setup({ onToggleHelp });
    v.key("keydown", "KeyD");
    expect(onToggleHelp).not.toHaveBeenCalled();
  });
});

describe("browser default action", () => {
  const cases: [string, boolean, (v: Viewer) => Event][] = [
    ["a camera key", true, (v) => v.key("keydown", "PageDown")],
    ["the help key", true, (v) => v.key("keydown", "Slash", { key: "?" })],
    ["another key", false, (v) => v.key("keydown", "Tab")],
    ["Ctrl+R", false, (v) => v.key("keydown", "KeyR", { ctrlKey: true })],
    ["a vertical wheel", true, (v) => v.wheel(100)],
    ["a horizontal wheel", false, (v) => v.wheel(0)],
    ["a left press", true, (v) => v.down(ELSEWHERE)],
    ["a middle press", true, (v) => v.down(ELSEWHERE, v.canvas, 1)],
    ["a right press", false, (v) => v.down(ELSEWHERE, v.canvas, 2)],
    ["a left drag", true, (v) => v.move(ELSEWHERE, LEFT)],
    ["a middle drag", true, (v) => v.move(ELSEWHERE, MIDDLE)],
    ["a move without a button", false, (v) => v.move(ELSEWHERE, 0)],
  ];
  for (const [label, prevented, act] of cases) {
    it(`is ${prevented ? "prevented" : "kept"} for ${label}`, () => {
      expect(act(setup()).defaultPrevented).toBe(prevented);
    });
  }
});

describe("without focus on the canvas", () => {
  const cases: [string, (v: Viewer) => Event][] = [
    ["the wheel", (v) => v.wheel(-500)],
    ["a press", (v) => v.down(ELSEWHERE)],
    ["a left drag", (v) => v.move(ELSEWHERE, LEFT)],
    ["a middle drag", (v) => v.move(ELSEWHERE, MIDDLE)],
  ];
  for (const [label, act] of cases) {
    it(`ignores ${label}`, () => {
      const v = setup();
      v.down(CANVAS_CENTRE);
      vi.stubGlobal("document", { activeElement: null });
      const before = pose(v);
      const event = act(v);
      v.controller.update(16);
      expect(event.defaultPrevented).toBe(false);
      expect(pose(v)).toEqual(before);
    });
  }
});
