import type { GameVersion } from "../types/7dtdmap.ts";
import { fetchJson } from "./utils.ts";

/** Shows the game version the published data comes from, e.g. `v3.5`. */
export async function showGameVersion(element: HTMLElement): Promise<void> {
  const { version } = await fetchJson<GameVersion>("game-version.json");
  element.textContent = `v${version}`;
}
