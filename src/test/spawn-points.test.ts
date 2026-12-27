import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { elementToSpawnPoint } from "../lib/spawn-points.ts";

function spawnPoint(attrs: Record<string, string>) {
  return { getAttribute: (name: string) => attrs[name] ?? null };
}

const warn = vi.fn();

beforeEach(() => {
  warn.mockClear();
  vi.spyOn(console, "warn").mockImplementation(warn);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("reads the fractional x and z of a spawn point", () => {
  expect(
    elementToSpawnPoint(
      spawnPoint({ position: "-191.5,42.11103,362.25", rotation: "0,60,0" }),
    ),
  ).toEqual({ x: -191.5, z: 362.25 });
  expect(warn).not.toHaveBeenCalled();
});

it.each(["1,2", "1,2,3,4", "10,x,20", ",2,3", "1,2,", ""])(
  "ignores a spawn point at the malformed position %j",
  (position) => {
    expect(elementToSpawnPoint(spawnPoint({ position }))).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
  },
);

it("ignores a spawn point without a position", () => {
  expect(elementToSpawnPoint(spawnPoint({}))).toBeNull();
});
