import type * as mapFiles from "../../lib/map-files.ts";
import type MapRendererClass from "./lib/map-renderer.ts";
import type { PrefabFilter } from "./lib/prefab-filter.ts";

export type { PrefabsFilterOutputMessage } from "./lib/prefab-filter.ts";

export type DtmOutputMessage = null | Uint8Array;

export type FileProcessorInputMessage =
  | { name: mapFiles.WorldFileName; blob: Blob }
  | { name: mapFiles.WorldFileName; url: string };

export interface FileProcessorOutputMessage {
  name: mapFiles.MapFileName;
  size: number;
}

export type MapRendererInputMessage = Partial<
  Pick<
    InstanceType<typeof MapRendererClass>,
    | "canvas"
    | "compositeCanvas"
    | "biomesAlpha"
    | "splat3Alpha"
    | "splat4Alpha"
    | "radAlpha"
    | "brightness"
    | "scale"
    | "prefabSignSize"
    | "prefabSignAlpha"
    | "prefabFootprintAlpha"
    | "filteredPrefabs"
    | "allPrefabs"
    | "spawnPoints"
    | "spawnPointAlpha"
    | "markerCoords"
    | "invalidate"
  >
>;

export type PrefabsFilterInputMessage = Partial<
  Pick<
    PrefabFilter,
    | "all"
    | "difficulty"
    | "prefabFilterRegexp"
    | "blockFilterRegexp"
    | "minMatchedBlockCount"
    | "markCoords"
    | "language"
    | "preExcludes"
    | "onlyNew"
  >
>;
