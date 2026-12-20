import { CanvasCursorInput } from "../index/canvas-cursor-input.ts";
import { CursorStore } from "../index/cursor-store.ts";
import type { CursorEventMessage } from "../index/cursor-store.ts";
import type { DtmHandler } from "../index/dtm-handler.ts";
import type { GameMapSize } from "../types/7dtdmap.ts";
import { gameCoords, gameMapSize } from "../lib/utils.ts";
import { describe, expect, it } from "vitest";
import { useFakeTime } from "./fake-time.ts";

function setup(size: GameMapSize | null) {
  const canvas = Object.assign(new EventTarget(), { width: 100, height: 100 });
  const dtmHandler: Pick<DtmHandler, "size"> = {
    size: () => Promise.resolve(size),
  };
  const store = new CursorStore();
  const messages: CursorEventMessage[] = [];
  store.addListener((m) => messages.push(m));
  new CanvasCursorInput(
    { canvas: canvas as unknown as HTMLCanvasElement },
    dtmHandler as DtmHandler,
    store,
  );
  return {
    messages,
    move: (offsetX: number, offsetY: number) => {
      canvas.dispatchEvent(
        Object.assign(new Event("mousemove"), {
          offsetX,
          offsetY,
          clientX: offsetX + 1000,
          clientY: offsetY + 2000,
        }),
      );
    },
    out: () => {
      canvas.dispatchEvent(new Event("mouseout"));
    },
  };
}

const MAP_SIZE = gameMapSize({ width: 200, height: 200 });

describe("CanvasCursorInput", () => {
  it("converts a canvas position to game coords and keeps the viewport position", async () => {
    using time = useFakeTime(0);
    const { messages, move } = setup(MAP_SIZE);

    move(60, 30);
    await time.tickAsync(10);

    expect(messages).toEqual([
      {
        coords: gameCoords({ x: 20, z: 40 }),
        clientPoint: { x: 1060, y: 2030 },
      },
    ]);
  });

  it("coalesces rapid moves into the latest one and spaces updates by 16ms", async () => {
    using time = useFakeTime(0);
    const { messages, move } = setup(MAP_SIZE);

    move(10, 10);
    move(50, 50);
    await time.tickAsync(10);
    expect(messages.map((m) => m.clientPoint?.x)).toEqual([1050]);

    move(60, 50);
    await time.tickAsync(15);
    expect(messages.length).toBe(1);
    move(70, 50);
    await time.tickAsync(1);
    expect(messages.map((m) => m.clientPoint?.x)).toEqual([1050, 1070]);
  });

  it("sends null coords while the map size is unknown", async () => {
    using time = useFakeTime(0);
    const { messages, move } = setup(null);

    move(60, 30);
    await time.tickAsync(10);

    expect(messages).toEqual([
      { coords: null, clientPoint: { x: 1060, y: 2030 } },
    ]);
  });

  it("sends null coords when the position is outside the map area", async () => {
    using time = useFakeTime(0);
    const { messages, move } = setup(MAP_SIZE);

    move(-1, 30);
    await time.tickAsync(10);

    expect(messages).toEqual([
      { coords: null, clientPoint: { x: 999, y: 2030 } },
    ]);
  });

  it("sends nulls when the cursor leaves the canvas", async () => {
    using time = useFakeTime(0);
    const { messages, move, out } = setup(MAP_SIZE);

    move(60, 30);
    await time.tickAsync(10);
    out();
    await time.tickAsync(16);

    expect(messages.length).toBe(2);
    expect(messages[1]).toEqual({ coords: null, clientPoint: null });
  });

  it("drops a pending move when the cursor leaves before it is sent", async () => {
    using time = useFakeTime(0);
    const { messages, move, out } = setup(MAP_SIZE);

    move(60, 30);
    out();
    await time.tickAsync(10);

    expect(messages).toEqual([{ coords: null, clientPoint: null }]);
  });
});
