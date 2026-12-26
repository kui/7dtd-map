import { fetchJson, printError } from "../lib/utils.ts";
import * as events from "../lib/events.ts";

interface Doms {
  select: HTMLSelectElement;
}

export interface EventMessage {
  mapName: string;
  mapDir: string;
}

export class BundledMapHandler {
  #doms: Doms;
  #listeners = new events.ListenerManager<EventMessage>();

  constructor(doms: Doms) {
    this.#doms = doms;

    this.#renderOptions().catch(printError);
    this.#doms.select.addEventListener("change", () => {
      if (this.#doms.select.value === "") return;
      this.#load(this.#doms.select.value).catch(printError);
    });
  }

  async #load(mapName: string) {
    try {
      await this.#listeners.dispatch({ mapName, mapDir: `maps/${mapName}` });
      // WHY: a choice refused during this load has cleared the select.
      this.#doms.select.value = mapName;
    } catch (e) {
      this.clearSelection();
      throw e;
    }
  }

  /** Must be called when the select's map is no longer the loaded one. */
  clearSelection() {
    // WHY: the browser fires no change event when the selected map is chosen again.
    this.#doms.select.value = "";
  }

  async #renderOptions() {
    const maps = await fetchJson<string[]>("maps/index.json");
    for (const map of maps) {
      const option = document.createElement("option");
      option.value = map;
      option.text = map;
      this.#doms.select.appendChild(option);
    }
  }

  addListener(fn: (m: EventMessage) => unknown) {
    this.#listeners.addListener(fn);
  }
}
