import { CursorStore } from "../index/cursor-store.ts";
import { gameCoords } from "../lib/utils.ts";
import { describe, expect, it, vi } from "vitest";

describe("CursorStore", () => {
  it("broadcasts each message to every listener in registration order", async () => {
    const store = new CursorStore();
    const calls: unknown[] = [];
    store.addListener((m) => calls.push(["first", m]));
    store.addListener((m) => calls.push(["second", m]));
    const message = {
      coords: gameCoords({ x: 1, z: 2 }),
      clientPoint: { x: 3, y: 4 },
    };

    await store.set(message);

    expect(calls).toEqual([
      ["first", message],
      ["second", message],
    ]);
  });

  it("exposes the new coords by the time listeners run", async () => {
    const store = new CursorStore();
    const seen = vi.fn();
    store.addListener(() => {
      seen(store.coords);
    });
    const coords = gameCoords({ x: 1, z: 2 });

    expect(store.coords).toBeNull();
    await store.set({ coords, clientPoint: { x: 3, y: 4 } });
    await store.set({ coords: null, clientPoint: null });

    expect(seen.mock.calls).toEqual([[coords], [null]]);
  });
});
