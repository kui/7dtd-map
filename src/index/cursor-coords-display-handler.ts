import type { CursorStore } from "./cursor-store.ts";
import type { DtmHandler } from "./dtm-handler.ts";
import type { GameCoords } from "../types/7dtdmap.ts";

import { throttledInvoker } from "../lib/throttled-invoker.ts";
import { printError } from "../lib/utils.ts";

interface Doms {
  output: HTMLElement;
}

const EMPTY = "E/W: -, N/S: -, Elev: -";

/** Resolves elevation here, not in `CursorStore`: it is async and not every subscriber needs it. */
export class CursorCoordsDisplayHandler {
  #doms: Doms;
  #dtmHandler: DtmHandler;
  #lastCoords: GameCoords | null = null;

  constructor(doms: Doms, cursorStore: CursorStore, dtmHandler: DtmHandler) {
    this.#doms = doms;
    this.#dtmHandler = dtmHandler;

    cursorStore.addListener(({ coords }) => {
      this.#lastCoords = coords;
      this.#update().catch(printError);
    });
  }

  #update = throttledInvoker(() => this.#updateImmediately(), 100);

  async #updateImmediately() {
    const coords = this.#lastCoords;
    if (!coords) {
      this.#doms.output.textContent = EMPTY;
      return;
    }
    const y = (await this.#dtmHandler.getElevation(coords)) ?? "-";
    this.#doms.output.textContent = `E/W: ${coords.x.toString()}, N/S: ${coords.z.toString()}, Elev: ${y.toString()}`;
  }
}
