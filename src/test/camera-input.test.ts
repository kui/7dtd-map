import { describe, expect, it, vi } from "vitest";
import {
  CANVAS_CENTRE,
  LEFT,
  MIDDLE,
  setup,
  TERRAIN,
  type Viewer,
} from "./camera-viewer.ts";

const ELSEWHERE: [number, number] = [900, 550];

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

/** Change of the camera pose over one frame. */
function step(v: Viewer): number[] {
  const before = pose(v);
  v.controller.update(16);
  return pose(v).map((value, i) => value - before[i]);
}

describe("overlapping keys", () => {
  const stepOf = (code: string) => {
    const v = setup();
    v.key("keydown", code);
    return step(v);
  };
  const expectStep = (actual: number[], expected: number[]) => {
    for (const [i, value] of expected.entries()) {
      expect(actual[i]).toBeCloseTo(value, 6);
    }
  };
  const still = [0, 0, 0, 0, 0, 0, 0];

  const opposites = [
    ["KeyD", "KeyA"],
    ["KeyW", "KeyS"],
    ["KeyR", "KeyF"],
    ["Equal", "Minus"],
  ].flatMap(([a, b]) => [
    [a, b],
    [b, a],
  ]);
  for (const [held, tapped] of opposites) {
    it(`stands still with ${held} and ${tapped}, and follows ${held} again once ${tapped} is released`, () => {
      const v = setup();
      v.key("keydown", held);
      v.key("keydown", tapped);
      expectStep(step(v), still);
      v.key("keyup", tapped);
      expectStep(step(v), stepOf(held));
      v.key("keyup", held);
      expectStep(step(v), still);
    });
  }

  const synonyms = [
    ["KeyA", "ArrowLeft"],
    ["KeyD", "ArrowRight"],
    ["KeyW", "ArrowUp"],
    ["KeyS", "ArrowDown"],
    ["KeyR", "PageUp"],
    ["KeyF", "PageDown"],
    ["Equal", "NumpadAdd"],
    ["Minus", "NumpadSubtract"],
  ];
  for (const [first, second] of synonyms) {
    it(`moves at the speed of one key until both ${first} and ${second} are released`, () => {
      const v = setup();
      v.key("keydown", first);
      v.key("keydown", second);
      expectStep(step(v), stepOf(first));
      v.key("keyup", first);
      // WHY: the size of a tilt or zoom step depends on the pose, so reset it.
      v.controller.onUpdateTerrain(6144, TERRAIN);
      expectStep(step(v), stepOf(first));
      v.key("keyup", second);
      expectStep(step(v), still);
    });
  }
});

describe("missed key release", () => {
  const modifiers = [
    ["Control", "ctrlKey"],
    ["Alt", "altKey"],
    ["Meta", "metaKey"],
  ];
  for (const [name, flag] of modifiers) {
    it(`stops when the key is released while ${name} is down`, () => {
      const v = setup();
      v.key("keydown", "KeyW");
      v.key("keydown", `${name}Left`, { [flag]: true });
      v.key("keyup", "KeyW", { [flag]: true });
      v.key("keyup", `${name}Left`);
      const before = pose(v);
      v.controller.update(16);
      expect(pose(v)).toEqual(before);
    });
  }

  it("stops when Tab moves the focus away", () => {
    const v = setup();
    v.key("keydown", "KeyD");
    v.key("keydown", "KeyR");
    v.key("keydown", "Tab");
    v.canvas.dispatchEvent(new Event("blur"));
    const before = pose(v);
    v.controller.update(16);
    expect(pose(v)).toEqual(before);
  });

  it("stands still when reopened after Esc closed the dialog", () => {
    const v = setup();
    const start = pose(v);
    v.key("keydown", "KeyD");
    v.controller.update(16);
    v.key("keydown", "Escape");
    v.canvas.dispatchEvent(new Event("blur"));
    v.controller.onUpdateTerrain(6144, TERRAIN);
    v.controller.update(16);
    expect(pose(v)).toEqual(start);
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
