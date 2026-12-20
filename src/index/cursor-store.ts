import type { GameCoords } from "../types/7dtdmap.ts";
import * as events from "../lib/events.ts";

/** Position relative to the viewport, in CSS px. */
export interface ClientPoint {
  x: number;
  y: number;
}

export interface CursorEventMessage {
  /** `null` outside the map area, or while the map size is unknown. */
  coords: GameCoords | null;
  /** `null` when the cursor left the map view. */
  clientPoint: ClientPoint | null;
}

/** Kept DOM-free so input sources other than the 2D canvas can drive it. */
export class CursorStore {
  #coords: GameCoords | null = null;
  #listeners = new events.ListenerManager<CursorEventMessage>();

  get coords(): GameCoords | null {
    return this.#coords;
  }

  async set(message: CursorEventMessage): Promise<void> {
    this.#coords = message.coords;
    await this.#listeners.dispatch(message);
  }

  addListener(fn: events.Listener<CursorEventMessage>): void {
    this.#listeners.addListener(fn);
  }
}
