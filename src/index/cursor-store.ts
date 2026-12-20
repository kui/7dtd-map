import type { GameCoords } from "../types/7dtdmap.ts";
import * as events from "../lib/events.ts";

/** Position relative to the viewport, in CSS px. */
export interface ClientPoint {
  x: number;
  y: number;
}

export interface CursorEventMessage {
  /**
   * `null` when the cursor is outside the map area, or when the map
   * size is not yet known (no `map_info.xml` loaded).
   */
  coords: GameCoords | null;
  /** `null` when the cursor left the map view. */
  clientPoint: ClientPoint | null;
}

/**
 * Domain state for "what is under the cursor", broadcast to any number
 * of subscribers. Kept DOM-free so any input source can drive it, not
 * only the 2D canvas input adapter (`CanvasCursorInput`).
 */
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
