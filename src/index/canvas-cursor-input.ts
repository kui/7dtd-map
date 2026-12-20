import type { CursorStore } from "./cursor-store.ts";
import type { DtmHandler } from "./dtm-handler.ts";

import { canvasEventToGameCoords } from "../lib/dom-utils.ts";
import { throttledInvoker } from "../lib/throttled-invoker.ts";
import { printError } from "../lib/utils.ts";

interface Doms {
  canvas: HTMLCanvasElement;
}

/** The only cursor listener on the 2D map, so features share one coord conversion per sample. */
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

  /** Throttled at the source so a fast cursor does not run every subscriber several times per frame. */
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
