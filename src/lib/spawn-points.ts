import type { SpawnPoint } from "../types/7dtdmap.ts";
import { isTriple } from "../../lib/type-guards.ts";
import * as storage from "./storage.ts";

/**
 * Runs on the main thread because it uses `DOMParser`, which is not
 * available in workers.
 */
export async function loadSpawnPointsXml(): Promise<SpawnPoint[]> {
  const workspace = await storage.workspaceDir();
  const file = await workspace.get("spawnpoints.xml");
  if (!file) return [];
  const dom = new DOMParser().parseFromString(await file.text(), "text/xml");
  return Array.from(dom.getElementsByTagName("spawnpoint")).flatMap((e) => {
    const point = elementToSpawnPoint(e);
    return point ? [point] : [];
  });
}

/** Exported for testing without a DOM. Accepts anything with `getAttribute`. */
export function elementToSpawnPoint(e: {
  getAttribute(name: string): string | null;
}): SpawnPoint | null {
  const position = e.getAttribute("position");
  const nums = position?.split(",").map((s) => parseFloat(s)) ?? [];
  if (!isTriple(nums) || !nums.every((n) => Number.isFinite(n))) {
    console.warn("Ignore spawn point: position=", position);
    return null;
  }
  const [x, , z] = nums;
  return { x, z };
}
