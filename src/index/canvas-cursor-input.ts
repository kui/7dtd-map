import type { CursorStore } from "./cursor-store.ts";
import type { DtmHandler } from "./dtm-handler.ts";

import { canvasEventToGameCoords } from "../lib/dom-utils.ts";
import { throttledInvoker } from "../lib/throttled-invoker.ts";
import { printError } from "../lib/utils.ts";

interface Doms {
  canvas: HTMLCanvasElement;
}

/**
 * 2D map input adapter. Turns canvas `mousemove` / `mouseout` into
 * `CursorStore` updates. Holding the single listener here avoids
 * per-feature `mousemove` listeners and lets the canvas-to-game coord
 * conversion happen once per cursor sample.
 */
export class CanvasCursorInput {
  #doms: Doms;
  #dtmHandler: DtmHandler;
  #store: CursorStore;
  #lastEvent: MouseEvent | null = null;

  constructor(doms: Doms, dtmHandler: DtmHandler, store: CursorStore) {
    this.#doms = doms;
    this.#dtmHandler = dtmHandler;
    this.#store = store;

    doms.canvas.addEventListener(
      "mousemove",
      (e) => {
        this.#lastEvent = e;
        this.#update().catch(printError);
      },
      { passive: true },
    );
    doms.canvas.addEventListener("mouseout", () => {
      this.#lastEvent = null;
      this.#update().catch(printError);
    });
  }

  /**
   * Source-side throttle keeps the update rate near rAF so even a
   * fast-moving cursor does not fire dozens of subscriber chains per
   * frame. Subscribers can layer their own throttle on top when their
   * work (DOM writes, async fetches) is more expensive than the
   * dispatch itself.
   */
  #update = throttledInvoker(() => this.#updateImmediately(), 16);

  async #updateImmediately() {
    const event = this.#lastEvent;
    const size = await this.#dtmHandler.size();
    const coords =
      event && size
        ? canvasEventToGameCoords(event, size, this.#doms.canvas)
        : null;
    const clientPoint = event && { x: event.clientX, y: event.clientY };
    await this.#store.set({ coords, clientPoint });
  }
}
